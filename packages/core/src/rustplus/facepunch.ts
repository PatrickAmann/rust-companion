// Echte Umsetzung von RustPlusAuth/RustPlusPush gegen Facepunch, Google (FCM) und Expo.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { log } from '../log.js';
import { registerFcm } from './fcm.js';
import {
  codeFromInput,
  CODE_PATTERN,
  RustPlusError,
  type HistoryEntry,
  type PushCredentials,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
} from './ports.js';

export { codeFromInput };

const API = 'https://companion-rust.facepunch.com';
const ORIGIN = 'https://app.playrust.com';
const FACEPUNCH_HEADERS = { origin: ORIGIN };
// Statische Datei der Web-App, damit diese den Code nicht selbst einlöst
const RETURN_URL = `${ORIGIN}/assets/yandex-browser-manifest.json`;
/** Rücksprung von `FacepunchAuth.loginUrl()`: Der Code hängt als `#code=…` oder `?code=…` an dieser Adresse. */
export const LOGIN_RETURN_URL = RETURN_URL;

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
interface PushData {
  appData?: { key: string; value: string }[];
  persistentId?: string;
}
interface PushClient {
  on(event: 'ON_DATA_RECEIVED', cb: (data: PushData) => void): void;
  on(event: 'connect', cb: () => void): void;
  connect(): Promise<void>;
  destroy(): void;
}
const PushReceiverClient = require('@liamcottle/push-receiver/src/client') as new (
  androidId: string,
  securityToken: string,
  persistentIds: string[],
) => PushClient;

function tokenPayload(token: string): string {
  try {
    return Buffer.from(token.split('.')[0] ?? '', 'base64').toString('utf8');
  } catch {
    return '';
  }
}

/** Ablauf (ms seit Epoche) aus dem Token `base64(json).signatur` (`exp` als Zahl oder Zahlen-String); null, wenn nicht lesbar. */
export function tokenExpiry(token: string): number | null {
  try {
    const exp = Number((JSON.parse(tokenPayload(token)) as { exp?: unknown }).exp);
    return typeof exp === 'number' && Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** SteamID aus dem Token-Payload; direkt aus dem Text gelesen, weil eine JSON-Zahl (uint64) Genauigkeit verlöre. */
export function tokenSteamId(token: string): string | null {
  return /"steamId"\s*:\s*"?(\d{5,20})"?/i.exec(tokenPayload(token))?.[1] ?? null;
}

/** `Retry-After` als Sekunden oder Datum; unlesbar oder vergangen: ohne Angabe */
export function retryAfter(header: string | null, now = Date.now()): { retryAfterMs?: number } {
  if (!header) return {};
  const text = header.trim();
  const ms = /^\d{1,9}$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
  return Number.isFinite(ms) && ms > 0 ? { retryAfterMs: ms } : {};
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  invalidStatuses: number[] = [],
  outer?: AbortSignal,
  method: 'POST' | 'DELETE' = 'POST',
): Promise<unknown> {
  const host = new URL(url).host;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: outer ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), outer]) : AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new RustPlusError('UNAVAILABLE', `${host}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    // Der Antworttext kann Geheimnisse spiegeln: nur den Statuscode melden
    const code = invalidStatuses.includes(res.status) ? 'CODE_INVALID' : 'UNAVAILABLE';
    throw new RustPlusError(code, `${host}: HTTP ${res.status}`, {
      status: res.status,
      ...retryAfter(res.headers.get('retry-after')),
    });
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
    const code = codeFromInput(input);
    if (!CODE_PATTERN.test(code)) throw new RustPlusError('CODE_INVALID', 'Code hat ein ungültiges Format');
    const data = (await postJson(`${API}/login/exchange`, { code }, FACEPUNCH_HEADERS, [400, 401, 404])) as Record<
      string,
      unknown
    > | null;
    const token = String(data?.token ?? data?.Token ?? '');
    // Bevorzugt aus dem Token; im Body nur als String (eine JSON-Zahl wäre ungenau)
    const bodyId = data?.steamId ?? data?.SteamId;
    const steamId = tokenSteamId(token) ?? (typeof bodyId === 'string' ? bodyId : '');
    const expiresAt = tokenExpiry(token);
    if (!token || !steamId || expiresAt === null) {
      throw new RustPlusError('UNAVAILABLE', 'login/exchange: unerwartete Antwort');
    }
    return { steamId, token, expiresAt };
  }

  async history(token: string): Promise<HistoryEntry[]> {
    const data = await postJson(`${API}/api/history/read`, { AuthToken: token }, FACEPUNCH_HEADERS);
    if (!Array.isArray(data)) throw new RustPlusError('UNAVAILABLE', 'history/read: unerwartete Antwort');
    const objects = data.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && !Array.isArray(e));
    return objects.map((raw) => {
      let body: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(String(raw.data ?? ''));
        if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
      } catch {
        // Eintrag ohne lesbares `data`
      }
      return {
        id: String(raw.notificationId ?? ''),
        at: Date.parse(String(raw.date ?? '')) || 0,
        title: String(raw.title ?? ''),
        message: String(raw.body ?? ''),
        body,
      };
    });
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

const REGISTER_TIMEOUT_MS = 60_000;
const SPARE_MAX_MS = 24 * 3_600_000;
/** Statuscodes, mit denen Facepunch das Gerät selbst ablehnt (nicht den Account oder das Token) */
const DEVICE_REJECTED = [400, 404, 409, 410, 422];

function usable(creds: PushCredentials | undefined): FacepunchPushCredentials | undefined {
  if (!creds) return undefined;
  const { androidId, securityToken, expoPushToken, deviceId } = creds;
  if (![androidId, securityToken, expoPushToken, deviceId].every((v) => typeof v === 'string' && v !== '')) {
    return undefined;
  }
  return { androidId, securityToken, expoPushToken, deviceId } as FacepunchPushCredentials;
}

function deviceRejected(e: unknown): boolean {
  return e instanceof RustPlusError && DEVICE_REJECTED.includes(e.info?.status ?? 0);
}

/** Legt ein Gerät bei Google (FCM) und Expo an; bei Facepunch ist es damit noch nicht gemeldet */
async function createDevice(signal: AbortSignal): Promise<FacepunchPushCredentials> {
  const fcm = await registerFcm(FIREBASE, signal);
  const expo = (await postJson(
    'https://exp.host/--/api/v2/push/getExpoPushToken',
    {
      type: 'fcm',
      deviceId: randomUUID(),
      development: false,
      appId: FIREBASE.androidPackageName,
      deviceToken: fcm.fcm.token,
      projectId: EXPO_PROJECT_ID,
    },
    {},
    [],
    signal,
  )) as { data?: { expoPushToken?: string } } | null;
  const expoPushToken = expo?.data?.expoPushToken;
  if (!expoPushToken) throw new RustPlusError('UNAVAILABLE', 'Expo: kein Push-Token in der Antwort');
  return { androidId: fcm.gcm.androidId, securityToken: fcm.gcm.securityToken, expoPushToken, deviceId: randomUUID() };
}

/** Meldet das Gerät mit dem Token bei Facepunch an */
async function announce(token: string, device: FacepunchPushCredentials, signal: AbortSignal): Promise<void> {
  await postJson(
    `${API}/api/push/register`,
    { AuthToken: token, DeviceId: device.deviceId, PushKind: PUSH_KIND_EXPO_V2, PushToken: device.expoPushToken },
    FACEPUNCH_HEADERS,
    [],
    signal,
  );
}

export class FacepunchPush implements RustPlusPush {
  /** RCP-0069: angelegtes Gerät, dessen Anmeldung bei Facepunch scheiterte; nur im Speicher, an keinen Account gebunden */
  private spare: { creds: FacepunchPushCredentials; at: number } | undefined;

  /**
   * Alle Schritte teilen sich eine Zeitgrenze; danach ist jede Anfrage abgebrochen und nichts läuft weiter.
   * RCP-0069: ein bestehendes Gerät (`reuse`) wird nur neu angemeldet; ein neues entsteht erst, wenn Facepunch das
   * bestehende als Gerät ablehnt. Ein neu angelegtes, das Facepunch (noch) nicht annahm, bleibt für den nächsten Versuch.
   */
  async register(token: string, reuse?: PushCredentials): Promise<PushCredentials> {
    const signal = AbortSignal.timeout(REGISTER_TIMEOUT_MS);
    const known = usable(reuse);
    if (known) {
      try {
        await announce(token, known, signal);
        return { ...known };
      } catch (e) {
        if (!deviceRejected(e)) throw e;
      }
    }
    const kept = this.spare && Date.now() - this.spare.at < SPARE_MAX_MS ? this.spare.creds : undefined;
    this.spare = undefined;
    const device = kept ?? (await createDevice(signal));
    try {
      await announce(token, device, signal);
    } catch (e) {
      if (!deviceRejected(e)) this.spare = { creds: device, at: Date.now() };
      throw e;
    }
    return { ...device };
  }

  async unregister(token: string, creds: PushCredentials): Promise<void> {
    await postJson(
      `${API}/api/push/unregister`,
      { AuthToken: token, DeviceId: asCredentials(creds).deviceId },
      { ...FACEPUNCH_HEADERS, accept: 'application/json' },
      [],
      undefined,
      'DELETE',
    );
  }

  async listen(
    creds: PushCredentials,
    opts: { persistentIds: string[] },
    onPush: (p: PushNotification) => void,
  ): Promise<{ stop(): Promise<void> }> {
    const { androidId, securityToken } = asCredentials(creds);
    // Der Client schickt die IDs beim Login an Google, damit sie nicht erneut zugestellt werden
    const client = new PushReceiverClient(androidId, securityToken, [...opts.persistentIds]);
    let stopped = false;
    const stop = () => {
      stopped = true;
      client.connect = async () => {}; // kein Wiederverbinden mehr
      client.destroy();
    };
    client.on('ON_DATA_RECEIVED', (data) => {
      if (stopped || !data.persistentId) return;
      const app = Object.fromEntries((data.appData ?? []).map((e) => [e.key, e.value]));
      let body: Record<string, unknown> = {};
      try {
        body = app.body ? (JSON.parse(app.body) as Record<string, unknown>) : {};
      } catch {
        // Rohdaten ohne lesbaren body weiterreichen
      }
      onPush({
        id: data.persistentId,
        channel: app.channelId ?? '',
        title: app.title ?? '',
        message: app.message ?? '',
        body,
      });
    });
    // Ein zu spät eröffneter Socket (stop() während checkIn/Wiederverbinden) wird sofort wieder geschlossen
    client.on('connect', () => {
      if (stopped) client.destroy();
    });
    // Die Verbindung zu Google kann lange dauern oder hängen: nicht darauf warten
    client.connect().then(
      () => {
        if (stopped) client.destroy();
      },
      (e: unknown) => log('rustplus', `Push-Verbindung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`),
    );
    // Restgrenze: stop() während eines checkIn-Wiederholversuchs der Bibliothek endet erst, wenn Google wieder erreichbar
    // ist (sie wiederholt dort ohne Obergrenze und ohne Abbruchmöglichkeit); danach wird die Verbindung sofort geschlossen.
    return { stop: async () => stop() };
  }
}
