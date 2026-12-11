// Öffentlicher Steam-Profilname zu einer SteamID64 (RCP-0046): eine Anfrage an steamcommunity.com je Eingabe im
// Tracker, nur auf Nutzeraktion. Eigene kleine Abfrage statt `RustPlusAuth.steamName` des Kerns, weil sie
// Weiterleitungen nur auf demselben Host folgt und „unbekannt“ von „nicht erreichbar“ trennt.
import { STEAM_ID_RE } from './trackerinput.js';

export type SteamNameResult =
  | { ok: true; name: string }
  /** `detail`: Art des Fehlers fürs Log (Statuscode, Zeitlimit, Netzfehler), nie die SteamID oder eine Adresse */
  | { ok: false; why: 'unknown' | 'unavailable'; detail?: string }
  /** Steam begrenzt Anfragen (HTTP 429); `retryMs`: frühestens dann wieder fragen */
  | { ok: false; why: 'limited'; retryMs: number };

export interface SteamNames {
  /** Profilname zur SteamID64; `unknown`: Steam kennt das Profil nicht oder nennt keinen Namen */
  name(steamId: string): Promise<SteamNameResult>;
}

const HOST = 'steamcommunity.com';
const TIMEOUT_MS = 10_000;
const MAX_HOPS = 3;
/** Pause nach HTTP 429 ohne `Retry-After` */
const LIMIT_MS = 5 * 60_000;
const MAX_CHARS = 200_000;

const decode = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Name aus der XML-Fassung des Profils; `null`: kein Name darin */
export function parseSteamProfile(xml: string): string | null {
  const m = /<steamID>\s*(?:<!\[CDATA\[(.*?)\]\]>|([^<]*))\s*<\/steamID>/s.exec(xml.slice(0, MAX_CHARS));
  if (!m) return null;
  const name = (m[1] ?? decode(m[2] ?? '')).trim();
  return name || null;
}

export function steamProfiles(fetchImpl: typeof fetch = fetch): SteamNames {
  return {
    async name(steamId) {
      if (!STEAM_ID_RE.test(steamId)) return { ok: false, why: 'unknown' };
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
      const headers = { Accept: 'text/xml', 'User-Agent': 'rust-companion-desktop' };
      const read = async (res: Response): Promise<SteamNameResult> => {
        if (res.status === 404) return { ok: false, why: 'unknown' };
        if (res.status === 429) {
          const seconds = Number(res.headers.get('Retry-After'));
          const wait = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : LIMIT_MS;
          return { ok: false, why: 'limited', retryMs: Math.min(Math.max(wait, 60_000), 3_600_000) };
        }
        if (!res.ok) return { ok: false, why: 'unavailable', detail: `HTTP ${res.status}` };
        const name = parseSteamProfile(await res.text());
        return name ? { ok: true, name } : { ok: false, why: 'unknown' };
      };
      try {
        let url = new URL(`https://${HOST}/profiles/${steamId}/?xml=1`);
        for (let hop = 0; hop <= MAX_HOPS; hop++) {
          const res = await fetchImpl(url, { redirect: 'manual', signal: abort.signal, headers });
          if (res.type === 'opaqueredirect' || res.status === 0) {
            // Manche Laufzeiten (Chromium-Netzwerk) zeigen bei `manual` weder Status noch Ziel der Weiterleitung:
            // dann folgen lassen und das Ziel danach prüfen (nur https auf demselben Host gilt)
            const followed = await fetchImpl(url, { redirect: 'follow', signal: abort.signal, headers });
            const end = new URL(followed.url || url.href);
            if (end.protocol !== 'https:' || end.hostname !== HOST) {
              return { ok: false, why: 'unavailable', detail: 'Weiterleitung auf fremden Host' };
            }
            return await read(followed);
          }
          if (res.status >= 300 && res.status < 400) {
            // Profile mit eigener Adresse leiten weiter: nur auf demselben Host und nur über https folgen
            const next = new URL(res.headers.get('Location') ?? '', url);
            if (next.protocol !== 'https:' || next.hostname !== HOST) {
              return { ok: false, why: 'unavailable', detail: 'Weiterleitung auf fremden Host' };
            }
            url = next;
            continue;
          }
          return await read(res);
        }
        return { ok: false, why: 'unavailable', detail: 'zu viele Weiterleitungen' };
      } catch (e) {
        const cause = (e as { cause?: { code?: unknown } } | null)?.cause?.code;
        const kind = abort.signal.aborted ? 'Zeitlimit' : e instanceof Error ? e.name : 'Fehler';
        return {
          ok: false,
          why: 'unavailable',
          detail: typeof cause === 'string' ? `${kind} ${cause}`.slice(0, 60) : kind,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
