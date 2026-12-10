import { isIP } from 'node:net';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmOnlinePlayer,
  type BmPlayerStatus,
  type BmServer,
} from './ports.js';

const BASE_URL = 'https://api.battlemetrics.com';
const TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_MS = 60_000;

interface Resource {
  type?: string;
  id?: string;
  attributes?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}
interface Document {
  data?: Resource | Resource[];
  included?: Resource[];
}

/** `included` der Antwort; fehlt es, ist es leer, ein anderer Typ ist eine ungültige Antwort */
function included(doc: Document): Resource[] {
  if (doc.included === undefined) return [];
  if (!Array.isArray(doc.included)) throw new BattlemetricsError('UNAVAILABLE', 'Unerwartete Antwort');
  return doc.included.filter((r): r is Resource => typeof r === 'object' && r !== null);
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const time = (v: unknown) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : t;
};

function toServer(r: Resource): BmServer {
  const ip = str(r.attributes?.ip);
  const queryPort = num(r.attributes?.portQuery);
  const validAddress = isIP(ip) !== 0 && Number.isInteger(queryPort) && queryPort >= 1 && queryPort <= 65535;
  return {
    id: str(r.id),
    name: str(r.attributes?.name),
    players: num(r.attributes?.players),
    maxPlayers: num(r.attributes?.maxPlayers),
    // ip und queryPort bilden eine Adresse (A2S schickt UDP dorthin): nur gemeinsam und nur wenn beide gültig
    ...(validAddress ? { ip, queryPort } : {}),
  };
}

/** BM-Server-ID aus einer nackten Ziffernfolge oder einer URL `…/servers/rust/<id>`; sonst `null` */
export function parseBmServerRef(input: string): string | null {
  const text = input.trim();
  if (/^\d+$/.test(text)) return text;
  return /^https?:\/\/(?:www\.)?battlemetrics\.com\/servers\/rust\/(\d+)(?:[/?#].*)?$/i.exec(text)?.[1] ?? null;
}

/** BM-Spieler-ID aus einer nackten Ziffernfolge oder einer URL `…/players/<id>`; sonst `null` */
export function parseBmPlayerRef(input: string): string | null {
  const text = input.trim();
  if (/^\d+$/.test(text)) return text;
  return /^https?:\/\/(?:www\.)?battlemetrics\.com\/players\/(\d+)(?:[/?#].*)?$/i.exec(text)?.[1] ?? null;
}

/** Offizielle Battlemetrics-API; der Token geht nur in den Header, nie in Fehlertexte. */
export class BattlemetricsApi implements Battlemetrics {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async get(path: string): Promise<Document> {
    // setTimeout statt AbortSignal.timeout: nur so greifen Fake-Timer in Tests; der Timer deckt auch das Lesen des Bodys
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      return await this.request(path, abort.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(path: string, signal: AbortSignal): Promise<Document> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${BASE_URL}${path}`, {
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        signal,
      });
    } catch (e) {
      const what = e instanceof Error ? e.name : 'Fehler';
      throw new BattlemetricsError('UNAVAILABLE', `Battlemetrics nicht erreichbar (${what})`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new BattlemetricsError('UNAUTHORIZED', `Battlemetrics lehnt den Token ab (HTTP ${res.status})`);
    }
    if (res.status === 429) {
      const header = res.headers.get('Retry-After');
      const seconds = Number(header);
      const retryAfterMs = header !== null && header.trim() !== '' && seconds >= 0 ? seconds * 1000 : DEFAULT_RETRY_MS;
      throw new BattlemetricsError('RATE_LIMITED', 'Battlemetrics-Limit erreicht (HTTP 429)', retryAfterMs);
    }
    if (res.status === 400 || res.status === 404) {
      throw new BattlemetricsError('NOT_FOUND', `Battlemetrics kennt das nicht (HTTP ${res.status})`);
    }
    if (!res.ok) throw new BattlemetricsError('UNAVAILABLE', `Battlemetrics-Fehler (HTTP ${res.status})`);
    let doc: unknown;
    try {
      doc = await res.json();
    } catch {
      throw new BattlemetricsError('UNAVAILABLE', 'Battlemetrics lieferte keine lesbare Antwort');
    }
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
      throw new BattlemetricsError('UNAVAILABLE', 'Unerwartete Antwort');
    }
    return doc as Document;
  }

  async searchServers(name: string): Promise<BmServer[]> {
    const doc = await this.get(`/servers?filter[search]=${encodeURIComponent(name)}&filter[game]=rust&page[size]=10`);
    if (!Array.isArray(doc.data)) throw new BattlemetricsError('UNAVAILABLE', 'Unerwartete Antwort');
    return doc.data.map(toServer);
  }

  async server(id: string): Promise<{ server: BmServer; players: BmOnlinePlayer[] }> {
    const doc = await this.get(`/servers/${encodeURIComponent(id)}?include=player`);
    if (!doc.data || Array.isArray(doc.data)) throw new BattlemetricsError('UNAVAILABLE', 'Unerwartete Antwort');
    const players = included(doc)
      .filter((r) => r.type === 'player')
      .map((r) => ({ id: str(r.id), name: str(r.attributes?.name), sessionStart: time(r.attributes?.updatedAt) }));
    return { server: toServer(doc.data), players };
  }

  async player(id: string, serverId: string): Promise<BmPlayerStatus> {
    const doc = await this.get(`/players/${encodeURIComponent(id)}?include=server&fields[server]=name`);
    if (!doc.data || Array.isArray(doc.data)) throw new BattlemetricsError('UNAVAILABLE', 'Unerwartete Antwort');
    const seen = included(doc).find((r) => r.type === 'server' && r.id === serverId);
    return {
      id: str(doc.data.id) || id,
      name: str(doc.data.attributes?.name),
      online: seen?.meta?.online === true,
      lastSeen: time(seen?.meta?.lastSeen),
    };
  }
}
