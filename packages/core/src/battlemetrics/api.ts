import { isIP } from 'node:net';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmOnlinePlayer,
  type BmPlayerFound,
  type BmPlayerMatch,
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
  relationships?: Record<string, unknown>;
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

/** `data` eines Verweises (`relationships.<name>.data`), wenn es ein einzelnes Objekt ist */
function related(rel: unknown): Resource | undefined {
  const data = (rel as { data?: unknown } | undefined)?.data;
  return typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Resource) : undefined;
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

  /** `body`: JSON-Körper einer `POST`-Anfrage; ohne Angabe `GET` wie bisher */
  private async get(path: string, body?: unknown): Promise<Document> {
    // setTimeout statt AbortSignal.timeout: nur so greifen Fake-Timer in Tests; der Timer deckt auch das Lesen des Bodys
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      return await this.request(path, abort.signal, body);
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(path: string, signal: AbortSignal, body?: unknown): Promise<Document> {
    let res: Response;
    try {
      res = await this.fetchImpl(
        `${BASE_URL}${path}`,
        body === undefined
          ? { headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' }, signal }
          : {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${this.token}`,
                Accept: 'application/json',
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(body),
              signal,
            },
      );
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

  /**
   * Spieler zu einer SteamID64 (RCP-0046, nur Desktop-App). Die Antwort ist eine Liste von Kennungen mit Verweis auf
   * den Spieler; ob ein Token ohne RCON-Zugriff Treffer bekommt, ist nicht belegt (siehe Spec).
   */
  async matchSteamId(steamId: string): Promise<BmPlayerMatch[]> {
    let doc: Document;
    try {
      doc = await this.get('/players/match', {
        data: [{ type: 'identifier', attributes: { type: 'steamID', identifier: steamId } }],
      });
    } catch (e) {
      // Welchen Code Battlemetrics ohne Zugriff auf den Abgleich schickt, ist nicht belegt: jede Ablehnung der
      // Anfrage selbst (4xx außer 429) gilt als „mit diesem Token nicht möglich“, nicht als Ausfall
      if (e instanceof BattlemetricsError && e.code === 'UNAVAILABLE' && /\(HTTP 4\d\d\)$/.test(e.message)) {
        throw new BattlemetricsError('NOT_FOUND', e.message);
      }
      throw e;
    }
    if (!Array.isArray(doc.data)) throw new BattlemetricsError('UNAVAILABLE', 'Unerwartete Antwort');
    const ids = new Set<string>();
    for (const r of doc.data) {
      if (typeof r !== 'object' || r === null) continue;
      const id = str(related(r.relationships?.player)?.id);
      if (/^\d+$/.test(id)) ids.add(id);
    }
    return [...ids].map((id) => ({ id }));
  }

  /**
   * Namenssuche unter den Spielern eines Servers, auch offline (RCP-0046, nur Desktop-App). Online und „zuletzt
   * gesehen“ stehen je Spieler am Verweis auf den Server (`relationships.servers.data[].meta`), wenn die API sie
   * mit `include=server` liefert; lehnt sie das ab (HTTP 400), folgt eine zweite Anfrage ohne.
   */
  async searchPlayers(name: string, serverId: string): Promise<BmPlayerFound[]> {
    const base = `/players?filter[search]=${encodeURIComponent(name)}&filter[servers]=${encodeURIComponent(serverId)}&page[size]=20`;
    let doc: Document;
    try {
      doc = await this.get(`${base}&include=server&fields[server]=name`);
    } catch (e) {
      if (!(e instanceof BattlemetricsError && e.code === 'NOT_FOUND')) throw e;
      doc = await this.get(base);
    }
    if (!Array.isArray(doc.data)) throw new BattlemetricsError('UNAVAILABLE', 'Unerwartete Antwort');
    return doc.data
      .filter((r): r is Resource => typeof r === 'object' && r !== null && /^\d+$/.test(str(r.id)))
      .map((r) => {
        const servers = (r.relationships?.servers as { data?: unknown } | undefined)?.data;
        const seen = (Array.isArray(servers) ? (servers as Resource[]) : []).find(
          (x) => typeof x === 'object' && x !== null && x.id === serverId,
        );
        const online = seen?.meta?.online;
        return {
          id: str(r.id),
          name: str(r.attributes?.name),
          online: typeof online === 'boolean' ? online : null,
          lastSeen: time(seen?.meta?.lastSeen),
        };
      });
  }
}
