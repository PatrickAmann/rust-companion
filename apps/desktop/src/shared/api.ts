// Brücke zwischen Hauptprozess und Oberfläche: Typen und Kanalnamen. Keine Geheimnisse (Tokens bleiben im Hauptprozess).

export interface AppInfo {
  version: string;
  /** Ordner mit Datenbank, Log und Electron-Profil */
  dataDir: string;
  platform: string;
  /** Probe-Daten statt Facepunch (nur ungepackt mit `RC_DESKTOP_FAKE=1`) */
  fake: boolean;
}

/** Ein über Rust+ gekoppelter Server */
export interface ServerSummary {
  id: number;
  relayId: string;
  name: string;
  /** Anzahl gekoppelter Geräte */
  devices: number;
  /** Anzahl gekoppelter Accounts auf diesem Server */
  accounts: number;
  active: boolean;
}

/** Der gekoppelte Rust+-Account, ohne Token */
export interface AccountSummary {
  steamId: string;
  steamName: string;
  /** ms seit Epoche */
  expiresAt: number;
  status: 'active' | 'expired';
  /** Läuft in höchstens 3 Tagen ab (und ist noch nicht abgelaufen) */
  expiresSoon: boolean;
}

export interface AppState {
  account: AccountSummary | null;
  servers: ServerSummary[];
  /** Verbindung zum aktiven Server über das Relay */
  connection: { connected: boolean; text: string };
  /** Eine Kopplung läuft gerade (Login-Fenster offen oder Anmeldung bei Facepunch) */
  linking: boolean;
}

export type LinkResult =
  | { ok: true; steamName: string; expiresAt: number }
  | { ok: false; reason: 'cancelled' | 'busy' | 'invalid' | 'unavailable' | 'push'; text: string };

export interface DesktopApi {
  info(): Promise<AppInfo>;
  state(): Promise<AppState>;
  /** Öffnet das Login-Fenster und koppelt den Account (auch zum Erneuern) */
  link(): Promise<LinkResult>;
  /** Entfernt die Kopplung; `false`, wenn keine bestand */
  unlink(): Promise<boolean>;
  /** Macht den Server (ID aus `ServerSummary`) zum aktiven; `false`, wenn unbekannt */
  useServer(id: number): Promise<boolean>;
  /** Live-Daten des aktiven Servers; liest bei Bedarf neu */
  overview(): Promise<Overview>;
  /** Meldet, dass sich der Zustand geändert hat; gibt die Abmeldung zurück */
  onChanged(cb: () => void): () => void;
  /** Meldet einen Wechsel zwischen hell und dunkel; gibt die Abmeldung zurück */
  onTheme(cb: (dark: boolean) => void): () => void;
}

export const CHANNELS = {
  info: 'rc:info',
  state: 'rc:state',
  link: 'rc:link',
  unlink: 'rc:unlink',
  useServer: 'rc:use-server',
  overview: 'rc:overview',
  changed: 'rc:changed',
  theme: 'rc:theme',
} as const;

/** Live-Daten des aktiven Servers für die Übersicht */
export interface Overview {
  /** Name des aktiven Servers; `null` ohne aktiven Server */
  server: string | null;
  connection: { connected: boolean; text: string };
  /** Zeitpunkt der jüngsten Daten (ms seit Epoche); `null`, wenn noch nichts gelesen wurde */
  at: number | null;
  info: {
    players: number;
    maxPlayers: number;
    queued: number;
    mapSize: number;
    seed: number;
    /** ms seit Epoche; 0, wenn unbekannt */
    wipeAt: number;
  } | null;
  /** Uhrzeit im Spiel, z. B. `14:22 – 31 Minuten bis Nacht` */
  time: string | null;
  team: TeamMemberSummary[] | null;
  devices: { name: string; type: string }[];
}

export interface TeamMemberSummary {
  steamId: string;
  name: string;
  online: boolean;
  alive: boolean;
  leader: boolean;
  /** Planquadrat; `null` ohne bekannte Position */
  grid: string | null;
}
