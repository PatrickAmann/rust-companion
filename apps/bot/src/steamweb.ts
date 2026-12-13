// Steam Web API des Companion-Servers (RCP-0053): Profilname zu einer SteamID64 und Auflösen einer Adresse
// …/id/<Name>, nur mit dem Schlüssel des Betreibers (`RC_STEAM_KEY`) und nur auf Anfrage eines Nutzers
// (`POST /api/v1/tracker/resolve`). Der Schlüssel steht in der Adresse der Anfrage: deshalb kennt dieses Modul kein
// Log, gibt nie eine Adresse oder eine Meldung von `fetch` weiter (nur Statuscode und Art des Fehlers) und folgt
// keiner Weiterleitung. Gleiches Vorgehen wie `apps/desktop/src/main/steamweb.ts` (RCP-0047), eigene Fassung für
// den Bot (die Pakete teilen keinen Code außerhalb des Kerns).

/** SteamID64 eines Einzel-Accounts */
export const STEAM_ID_RE = /^7656119\d{10}$/;
/** Name einer Adresse …/id/<Name> (Annahme wie RCP-0047: Buchstaben, Ziffern, „_“, „-“, 2 bis 32 Zeichen) */
export const VANITY_RE = /^[0-9A-Za-z_-]{2,32}$/;
/** Form eines Schlüssels; andere Zeichen kommen so nie in die Adresse der Anfrage */
export const STEAM_KEY_RE = /^[0-9A-Za-z]{20,64}$/;

export type SteamFailure =
  /** `rejected`: Steam lehnt den Schlüssel ab (HTTP 401/403); `detail`: Statuscode oder Art des Fehlers */
  | { ok: false; why: 'unknown' | 'rejected' | 'unavailable'; detail?: string }
  /** Steam begrenzt Anfragen (HTTP 429) */
  | { ok: false; why: 'limited'; retryMs: number };

/** Port für die Auflösung; der Schlüssel steckt in der Umsetzung */
export interface SteamLookup {
  /** Profilname zur SteamID64 (`GetPlayerSummaries`) */
  summary(steamId: string): Promise<{ ok: true; name: string } | SteamFailure>;
  /** SteamID64 zum Namen einer Adresse …/id/<Name> (`ResolveVanityURL`) */
  vanity(name: string): Promise<{ ok: true; steamId: string } | SteamFailure>;
}

/** Eingabe der Auflösung: SteamID64, …/profiles/<SteamID64> oder …/id/<Name>; `undefined`: keine dieser Formen */
export function parseSteamInput(raw: string): { steamId: string } | { vanity: string } | undefined {
  const text = raw.trim();
  if (STEAM_ID_RE.test(text)) return { steamId: text };
  const m = /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([^/?#\s]+)\/?(?:[?#]\S*)?$/i.exec(text);
  if (!m) return undefined;
  if (m[1]!.toLowerCase() === 'profiles') return STEAM_ID_RE.test(m[2]!) ? { steamId: m[2]! } : undefined;
  return VANITY_RE.test(m[2]!) ? { vanity: m[2]! } : undefined;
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

/** Echte Abfrage mit dem Schlüssel des Betreibers; `fetchImpl` ersetzen Tests (nie echte Anfragen in Tests) */
export function steamLookup(key: string, fetchImpl: typeof fetch = fetch): SteamLookup {
  async function call(
    method: string,
    name: string,
    value: string,
  ): Promise<{ ok: true; response: Record<string, unknown> } | SteamFailure> {
    if (!STEAM_KEY_RE.test(key)) return { ok: false, why: 'rejected', detail: 'Form' };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(address(method, key, name, value), {
        // keine Weiterleitung: der Schlüssel in der Adresse ginge sonst an einen anderen Host
        redirect: 'error',
        signal: abort.signal,
        headers: { Accept: 'application/json', 'User-Agent': 'rust-companion' },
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
    async summary(steamId) {
      if (!STEAM_ID_RE.test(steamId)) return { ok: false, why: 'unknown' };
      const r = await call('GetPlayerSummaries/v2', 'steamids', steamId);
      if (!r.ok) return r;
      const players = Array.isArray(r.response.players) ? (r.response.players as unknown[]) : [];
      const player = players.find(
        (p): p is { personaname?: unknown } =>
          !!p && typeof p === 'object' && (p as { steamid?: unknown }).steamid === steamId,
      );
      const name = typeof player?.personaname === 'string' ? player.personaname.trim() : '';
      return name ? { ok: true, name } : { ok: false, why: 'unknown' };
    },

    async vanity(name) {
      if (!VANITY_RE.test(name)) return { ok: false, why: 'unknown' };
      const r = await call('ResolveVanityURL/v1', 'vanityurl', name);
      if (!r.ok) return r;
      const steamId = r.response.steamid;
      return r.response.success === 1 && typeof steamId === 'string' && STEAM_ID_RE.test(steamId)
        ? { ok: true, steamId }
        : { ok: false, why: 'unknown' };
    },
  };
}
