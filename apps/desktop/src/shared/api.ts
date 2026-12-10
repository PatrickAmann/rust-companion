// Brücke zwischen Hauptprozess und Oberfläche: Typen und Kanalnamen. Keine Geheimnisse (Tokens bleiben im Hauptprozess).

export interface AppInfo {
  version: string;
  /** Ordner mit Datenbank und Electron-Profil */
  dataDir: string;
  platform: string;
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

export interface DesktopApi {
  info(): Promise<AppInfo>;
  servers(): Promise<ServerSummary[]>;
  /** Meldet einen Wechsel zwischen hell und dunkel; gibt die Abmeldung zurück */
  onTheme(cb: (dark: boolean) => void): () => void;
}

export const CHANNELS = {
  info: 'rc:info',
  servers: 'rc:servers',
  theme: 'rc:theme',
} as const;
