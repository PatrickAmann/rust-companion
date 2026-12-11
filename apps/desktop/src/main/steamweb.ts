// Offizielle Steam Web API (RCP-0047): Profilname zu einer SteamID64 und Auflösen einer Adresse …/id/<Name>, nur mit
// dem eigenen Schlüssel des Nutzers und nur auf seine Eingabe im Tracker. Der Schlüssel steht in der Adresse der
// Anfrage: deshalb kennt dieses Modul kein Log, gibt nie eine Adresse oder eine Fehlermeldung von `fetch` weiter
// (nur Statuscode und Art des Fehlers) und folgt keiner Weiterleitung.
import { STEAM_ID_RE, VANITY_RE } from './trackerinput.js';

/** Seite, auf der Steam den eigenen Schlüssel ausstellt; die App öffnet nur diese feste Adresse */
export const STEAM_KEY_URL = 'https://steamcommunity.com/dev/apikey';
/**
 * Form eines Schlüssels, wie die App ihn annimmt. Annahme, nicht belegt: Steam zeigt 32 Hex-Zeichen; die App nimmt
 * bewusst weiter 20 bis 64 Buchstaben und Ziffern an. Andere Zeichen kommen so nie in die Adresse der Anfrage.
 */
export const STEAM_KEY_RE = /^[0-9A-Za-z]{20,64}$/;

export type SteamWebFailure =
  /** `rejected`: Steam lehnt den Schlüssel ab (HTTP 401/403); `detail`: Statuscode oder Art des Fehlers fürs Log */
  | { ok: false; why: 'unknown' | 'rejected' | 'unavailable'; detail?: string }
  /** Steam begrenzt Anfragen (HTTP 429); `retryMs`: frühestens dann wieder fragen */
  | { ok: false; why: 'limited'; retryMs: number };
export type SteamWebName = { ok: true; name: string } | SteamWebFailure;
export type SteamWebId = { ok: true; steamId: string } | SteamWebFailure;

export interface SteamWebApi {
  /** Profilname zur SteamID64 (`GetPlayerSummaries`); `unknown`: Steam kennt die ID nicht oder nennt keinen Namen */
  summary(key: string, steamId: string): Promise<SteamWebName>;
  /** SteamID64 zum Namen einer Adresse …/id/<Name> (`ResolveVanityURL`); `unknown`: kein Profil mit diesem Namen */
  vanity(key: string, name: string): Promise<SteamWebId>;
}

const HOST = 'api.steampowered.com';
const TIMEOUT_MS = 10_000;
/** Pause nach HTTP 429 ohne `Retry-After` */
const LIMIT_MS = 5 * 60_000;
/** Größte Antwort, die gelesen wird (eine Zusammenfassung ist rund 1 kB groß) */
const MAX_BYTES = 100_000;

/** Die einzige Stelle, an der die Adresse mit dem Schlüssel entsteht; sie verlässt dieses Modul nur in `fetch` */
function address(method: string, key: string, name: string, value: string): URL {
  const url = new URL(`https://${HOST}/ISteamUser/${method}/`);
  url.searchParams.set('key', key);
  url.searchParams.set(name, value);
  return url;
}

/** Liest höchstens `MAX_BYTES`; `null`: zu groß */
async function readLimited(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
  const reader = res.body?.getReader();
  if (!reader) return '';
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

export function steamWebApi(fetchImpl: typeof fetch = fetch): SteamWebApi {
  /** Eine Anfrage; liefert den Inhalt von `response` oder den Fehler, nie Adresse oder Meldung */
  async function call(
    method: string,
    key: string,
    name: string,
    value: string,
  ): Promise<{ ok: true; response: Record<string, unknown> } | SteamWebFailure> {
    // ein Schlüssel anderer Form geht gar nicht erst hinaus
    if (!STEAM_KEY_RE.test(key)) return { ok: false, why: 'rejected', detail: 'Form' };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(address(method, key, name, value), {
        // keine Weiterleitung: der Schlüssel in der Adresse ginge sonst an einen anderen Host
        redirect: 'error',
        signal: abort.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'User-Agent': 'rust-companion-desktop' },
      });
      if (res.status === 401 || res.status === 403) return { ok: false, why: 'rejected', detail: `HTTP ${res.status}` };
      if (res.status === 429) {
        const seconds = Number(res.headers.get('Retry-After'));
        const wait = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : LIMIT_MS;
        return { ok: false, why: 'limited', retryMs: Math.min(Math.max(wait, 60_000), 3_600_000) };
      }
      if (res.status !== 200) return { ok: false, why: 'unavailable', detail: `HTTP ${res.status}` };
      const text = await readLimited(res);
      if (text === null) return { ok: false, why: 'unavailable', detail: 'Antwort zu groß' };
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return { ok: false, why: 'unavailable', detail: 'Antwort unlesbar' };
      }
      const response = (body as { response?: unknown } | null)?.response;
      if (!response || typeof response !== 'object' || Array.isArray(response)) {
        return { ok: false, why: 'unavailable', detail: 'Antwort unlesbar' };
      }
      return { ok: true, response: response as Record<string, unknown> };
    } catch (e) {
      // Meldungen von `fetch` können die Adresse (und damit den Schlüssel) nennen: nur Art und Fehlercode
      const code = (e as { cause?: { code?: unknown } } | null)?.cause?.code;
      const kind = abort.signal.aborted ? 'Zeitlimit' : e instanceof TypeError ? 'Netzfehler' : 'Fehler';
      return {
        ok: false,
        why: 'unavailable',
        detail:
          typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) && !code.includes(key.toUpperCase())
            ? `${kind} ${code}`
            : kind,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async summary(key, steamId) {
      if (!STEAM_ID_RE.test(steamId)) return { ok: false, why: 'unknown' };
      const r = await call('GetPlayerSummaries/v2', key, 'steamids', steamId);
      if (!r.ok) return r;
      const players = Array.isArray(r.response.players) ? (r.response.players as unknown[]) : [];
      // nur der Eintrag der gefragten ID zählt; leere Liste: Steam kennt die ID nicht
      const player = players.find(
        (p): p is { personaname?: unknown } =>
          !!p && typeof p === 'object' && (p as { steamid?: unknown }).steamid === steamId,
      );
      const name = typeof player?.personaname === 'string' ? player.personaname.trim() : '';
      return name ? { ok: true, name } : { ok: false, why: 'unknown' };
    },

    async vanity(key, name) {
      if (!VANITY_RE.test(name)) return { ok: false, why: 'unknown' };
      const r = await call('ResolveVanityURL/v1', key, 'vanityurl', name);
      if (!r.ok) return r;
      const steamId = r.response.steamid;
      return r.response.success === 1 && typeof steamId === 'string' && STEAM_ID_RE.test(steamId)
        ? { ok: true, steamId }
        : { ok: false, why: 'unknown' };
    },
  };
}
