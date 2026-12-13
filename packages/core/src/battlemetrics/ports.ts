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

/** Spieler, dem Battlemetrics eine Kennung (hier: SteamID) zuordnet; den Namen liefert `player(id, …)` */
export interface BmPlayerMatch {
  id: string;
}

/** Treffer der Namenssuche auf einem Server */
export interface BmPlayerFound {
  id: string;
  name: string;
  /** auf diesem Server online; `null`: die Antwort sagt es nicht */
  online: boolean | null;
  /** zuletzt auf diesem Server gesehen (ms); `null`: unbekannt */
  lastSeen: number | null;
}

export interface Battlemetrics {
  searchServers(name: string): Promise<BmServer[]>;
  server(id: string): Promise<{ server: BmServer; players: BmOnlinePlayer[] }>;
  /** Status des Spielers auf diesem Server (nicht dort gesehen → online false, lastSeen null) */
  player(id: string, serverId: string): Promise<BmPlayerStatus>;
  /**
   * Spieler zu einer SteamID64 (`POST /players/match`). Optional und nur von der Desktop-App genutzt (RCP-0046); der
   * Bot ruft es nicht. Leere Liste: kein Treffer (oder der Token sieht keine); ohne Zugriff `UNAUTHORIZED`/`NOT_FOUND`.
   */
  matchSteamId?(steamId: string): Promise<BmPlayerMatch[]>;
  /**
   * Spieler mit diesem Namen, die auf dem Server gesehen wurden, auch offline (optional, RCP-0046; seit RCP-0053 auch
   * für die Kandidaten des Companion-Servers)
   */
  searchPlayers?(name: string, serverId: string): Promise<BmPlayerFound[]>;
}
