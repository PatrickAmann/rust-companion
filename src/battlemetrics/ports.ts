export class BattlemetricsError extends Error {
  constructor(
    readonly code: 'UNAUTHORIZED' | 'RATE_LIMITED' | 'NOT_FOUND' | 'UNAVAILABLE',
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'BattlemetricsError';
  }
}

export interface BmServer {
  id: string;
  name: string;
  players: number;
  maxPlayers: number;
  ip?: string;
  /** A2S-Port (`attributes.portQuery`) */
  queryPort?: number;
}

export interface BmOnlinePlayer {
  id: string;
  name: string;
  /** ms seit Epoche, null = unbekannt */
  sessionStart: number | null;
}

export interface BmPlayerStatus {
  id: string;
  name: string;
  online: boolean;
  /** ms, null = unbekannt */
  lastSeen: number | null;
}

export interface Battlemetrics {
  searchServers(name: string): Promise<BmServer[]>;
  server(id: string): Promise<{ server: BmServer; players: BmOnlinePlayer[] }>;
  /** Status des Spielers auf diesem Server (nicht dort gesehen → online false, lastSeen null) */
  player(id: string, serverId: string): Promise<BmPlayerStatus>;
}
