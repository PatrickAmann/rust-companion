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
  /** Geräte des aktiven Servers mit letztem Stand; fällige Abfragen laufen im Hintergrund (danach `onChanged`) */
  devices(): Promise<DevicesState>;
  /** Schaltet einen Smart Switch des aktiven Servers (`relayId` aus `DevicesState`) */
  switchDevice(relayId: string, entityId: string, on: boolean): Promise<DeviceResult>;
  /** Gibt dem Gerät einen eigenen Namen (höchstens 50 Zeichen) */
  renameDevice(relayId: string, entityId: string, name: string): Promise<DeviceResult>;
  /** Entfernt das Gerät aus der App (im Spiel bleibt es gekoppelt, bis es dort neu gekoppelt wird) */
  removeDevice(relayId: string, entityId: string): Promise<DeviceResult>;
  /** Timer, Wipe-Zeitpunkt, ungelesene Alarme und ein frischer Alarm (siehe `AlarmsState`) */
  alarms(): Promise<AlarmsState>;
  /** Ereignisprotokoll, neueste zuerst */
  events(query?: EventQuery): Promise<EventPage>;
  /** Setzt die Zahl ungelesener Alarme zurück */
  markAlarmsRead(): Promise<void>;
  /** Legt einen Timer für den aktiven Server an (1 bis 1440 Minuten) */
  createTimer(name: string, minutes: number): Promise<ActionResult>;
  cancelTimer(id: number): Promise<ActionResult>;
  /** Trägt den nächsten Wipe des Servers ein (ms seit Epoche); `null` löscht den Eintrag */
  setWipe(relayId: string, at: number | null): Promise<ActionResult>;
  settings(): Promise<NotifySettings>;
  /** Ändert einzelne Einstellungen und liefert den neuen Stand */
  setSettings(patch: Partial<NotifySettings>): Promise<NotifySettings>;
  testNotification(): Promise<ActionResult>;
  /** Nur im Probe-Modus (`AppInfo.fake`): löst Probe-Ereignisse aus bzw. liest gezählte Benachrichtigungen */
  probe(name: string, arg?: unknown): Promise<unknown>;
  /** Die App soll eine Ansicht öffnen (Klick auf eine Benachrichtigung) */
  onNavigate(cb: (view: string) => void): () => void;
  /** Text für die Sprachausgabe */
  onSpeak(cb: (text: string) => void): () => void;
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
  devices: 'rc:devices',
  switchDevice: 'rc:device-switch',
  renameDevice: 'rc:device-rename',
  removeDevice: 'rc:device-remove',
  alarms: 'rc:alarms',
  events: 'rc:events',
  markAlarmsRead: 'rc:alarms-read',
  createTimer: 'rc:timer-create',
  cancelTimer: 'rc:timer-cancel',
  setWipe: 'rc:wipe-set',
  settings: 'rc:settings',
  setSettings: 'rc:settings-set',
  testNotification: 'rc:notify-test',
  probe: 'rc:probe',
  navigate: 'rc:navigate',
  speak: 'rc:speak',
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
  /** Letzter Tod und letzter Spawn (ms seit Epoche); 0, wenn unbekannt */
  deathAt: number;
  spawnAt: number;
}

export type DeviceKind = 'switch' | 'alarm' | 'storage' | 'other';

/** Inhalt eines Storage Monitors */
export interface StorageSummary {
  /** Gleiche Gegenstände zusammengezählt, größte Menge zuerst; Namen kennt die App noch nicht, nur die ID */
  items: { itemId: number; quantity: number; blueprint: boolean }[];
  /** Belegte Plätze */
  slots: number;
  capacity: number;
  /** Der Behälter ist ein Tool Cupboard (meldet Schutz) */
  cupboard: boolean;
  /** Ende des Upkeeps in ms seit Epoche; 0 ohne Schutz */
  protectionExpiry: number;
}

/** Ein per Rust+ gekoppeltes Gerät des aktiven Servers */
export interface DeviceSummary {
  entityId: string;
  /** Eigener Name, sonst der Name aus der Kopplung */
  name: string;
  pairedName: string;
  /** `Smart Switch`, `Smart Alarm`, `Storage Monitor` oder `Gerät` */
  type: string;
  kind: DeviceKind;
  /** `pending`: wird gerade zum ersten Mal gelesen; `unknown`: kein Stand; `unreachable`: Rust+ kennt das Gerät nicht mehr */
  state: 'pending' | 'unknown' | 'ok' | 'unreachable';
  /** Schalter: an; Alarm: ausgelöst; sonst und ohne Stand `null`. Bei `unreachable` der letzte bekannte Wert. */
  on: boolean | null;
  /** Zeitpunkt des Stands (ms seit Epoche) */
  at: number | null;
  /** Smart Alarm: letzte Auslösung (ms seit Epoche), `null`: noch nie */
  lastTriggered: number | null;
  storage: StorageSummary | null;
  /** Wird gerade geschaltet */
  busy: boolean;
}

export interface DevicesState {
  /** Name des aktiven Servers; `null` ohne aktiven Server */
  server: string | null;
  relayId: string | null;
  connection: { connected: boolean; text: string };
  devices: DeviceSummary[];
}

export type DeviceResult = { ok: true; text?: string } | { ok: false; text: string };

export type ActionResult = DeviceResult;

export const EVENT_KINDS = ['alarm', 'team', 'device', 'connection', 'timer'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Ein Eintrag des Ereignisprotokolls */
export interface EventEntry {
  id: number;
  relayId: string;
  /** Name des Servers, wenn es nicht der aktive ist; sonst `null` */
  server: string | null;
  /** ms seit Epoche */
  at: number;
  kind: EventKind;
  /** Unterart, z. B. `death`, `online`, `switch`, `upkeep`, `lost`, `expired` */
  type: string;
  text: string;
  /** Nur Alarme: Kontext für die Raid-Zeitleiste */
  alarm: {
    /** Text des Alarm-Pushs; leer, wenn nur der Broadcast ankam */
    message: string;
    /** Auslösungen kurz nacheinander */
    count: number;
    /** Letzte Auslösung (ms seit Epoche) */
    last: number;
    /** Wer vom Team online war; `null`: unbekannt */
    teamOnline: string[] | null;
    teamTotal: number | null;
  } | null;
}

export interface EventQuery {
  /** Nur diese Arten; ohne Angabe alle */
  kinds?: EventKind[];
  /** Nur Einträge mit kleinerer ID („mehr laden“) */
  before?: number;
  /** Höchstens so viele (1 bis 200, Standard 50) */
  limit?: number;
  /** `active` (Standard): nur der aktive Server; `all`: alle Server */
  scope?: 'active' | 'all';
}

export interface EventPage {
  /** Aktiver Server zum Zeitpunkt der Abfrage */
  relayId: string | null;
  events: EventEntry[];
  /** Es gibt ältere Einträge */
  more: boolean;
}

export interface TimerSummary {
  id: number;
  relayId: string;
  name: string;
  /** ms seit Epoche */
  createdAt: number;
  endsAt: number;
  /** Name aus dem Teamchat; `null`: in der App angelegt */
  by: string | null;
}

export interface AlarmsState {
  relayId: string | null;
  server: string | null;
  /** Laufende Timer aller Server, der nächste zuerst */
  timers: TimerSummary[];
  /** Vom Nutzer eingetragener nächster Wipe des aktiven Servers (ms seit Epoche) */
  wipeAt: number | null;
  /** Ungelesene Alarme (alle Server) */
  unread: number;
  /** Jüngster ungelesener Alarm der letzten 10 Minuten */
  alarm: EventEntry | null;
}

export interface NotifySettings {
  /** Benachrichtigung beim Tod eines Teammitglieds */
  death: boolean;
  /** Benachrichtigung, wenn ein Teammitglied online oder offline geht */
  teamOnline: boolean;
  /** Benachrichtigung bei Upkeep unter 24 h */
  upkeep: boolean;
  /** Benachrichtigung bei abgelaufenem Timer */
  timer: boolean;
  /** Sprachausgabe bei Alarm und abgelaufenem Timer */
  speech: boolean;
  /** Benachrichtigungen ohne Ton */
  silent: boolean;
  /** `!time` und `!timer` im Teamchat des Spiels beantworten, Timer dort ansagen */
  teamChat: boolean;
}
