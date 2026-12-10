// Brücke zwischen Hauptprozess und Oberfläche: Typen und Kanalnamen. Keine Geheimnisse (Tokens bleiben im Hauptprozess).
import type { MapItem, MapItemInput } from './mapitems.js';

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
  /** Karte des aktiven Servers: Maße, Monumente, Team, Marker, eigene Einträge (ohne Bild, siehe `mapImage`) */
  map(): Promise<MapState>;
  /** Bild zur Karte `MapInfo.id` (einmal je Karte abrufen); `null`, wenn die Karte inzwischen eine andere ist */
  mapImage(id: string): Promise<MapImage | null>;
  /** Lädt das Kartenbild des aktiven Servers neu (`getMap`) */
  reloadMap(): Promise<ActionResult>;
  /**
   * Legt einen eigenen Marker oder eine Zone an (`id` = `null`) oder ändert ihn. `updatedAt` ist der Stand des
   * Eintrags, den die Oberfläche bearbeitet hat; weicht er ab, lehnt der Hauptprozess ab (`stale`).
   */
  saveMapItem(
    ctx: MapContext,
    id: number | null,
    input: MapItemInput,
    updatedAt?: number | null,
  ): Promise<MapItemResult>;
  deleteMapItem(ctx: MapContext, id: number): Promise<ActionResult>;
  /** Schaltet Ebenen der Karte im Hauptfenster und liefert den neuen Stand */
  setMapLayers(patch: Partial<MapLayers>): Promise<MapLayers>;
  /** Minimap (eigenes Fenster): offen, Deckkraft, Mitlaufen, Ebenen, Ausschnitt */
  minimap(): Promise<MinimapState>;
  /** Öffnet oder schließt die Minimap bzw. ändert ihre Einstellungen; liefert den neuen Stand */
  setMinimap(patch: MinimapPatch): Promise<MinimapState>;
  /** Holt das Fenster der Minimap in Standardgröße auf den Hauptbildschirm zurück */
  resetMinimap(): Promise<MinimapState>;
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
  map: 'rc:map',
  mapImage: 'rc:map-image',
  reloadMap: 'rc:map-reload',
  saveMapItem: 'rc:map-item-save',
  deleteMapItem: 'rc:map-item-delete',
  setMapLayers: 'rc:map-layers',
  minimap: 'rc:minimap',
  setMinimap: 'rc:minimap-set',
  resetMinimap: 'rc:minimap-reset',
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
  /** Position in Spielkoordinaten (Meter); `null`, wenn Rust+ keine meldet (0/0) */
  x: number | null;
  y: number | null;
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

export const MAP_LAYERS = ['grid', 'monuments', 'team', 'deaths', 'markers', 'own'] as const;
export type MapLayer = (typeof MAP_LAYERS)[number];
/** Sichtbare Ebenen der Karte */
export type MapLayers = Record<MapLayer, boolean>;
export const LAYER_NAMES: Record<MapLayer, string> = {
  grid: 'Raster',
  monuments: 'Monumente',
  team: 'Team',
  deaths: 'Todesorte',
  markers: 'Marker von Rust+',
  own: 'Eigene Marker & Zonen',
};

export interface MapMonument {
  /** Lesbarer Name (Tabelle der App, sonst der bereinigte Token) */
  name: string;
  /** Kleiner Eintrag (z. B. Tunnel-Eingang): erst bei näherem Zoom beschriftet */
  minor: boolean;
  x: number;
  y: number;
}

/** Das geladene Kartenbild des aktiven Servers (die Bytes kommen getrennt über `mapImage`) */
export interface MapInfo {
  /** Kennung dieses Bilds; ändert sich mit Server, Wipe und jedem Neuladen */
  id: string;
  /** Kennung des Wipes (Seed, Kartengröße, Wipe-Zeitpunkt): eigene Marker und Zonen gehören dazu */
  wipe: string;
  width: number;
  height: number;
  oceanMargin: number;
  mapSize: number;
  /** ms seit Epoche */
  loadedAt: number;
  /** `false`: letzter Stand aus dem Zwischenspeicher, ohne Verbindung nicht mit dem Server abgeglichen */
  current: boolean;
  monuments: MapMonument[];
}

export interface MapImage {
  bytes: Uint8Array;
  /** `image/jpeg` oder `image/png` */
  type: string;
}

export interface MapTeamMember {
  steamId: string;
  name: string;
  online: boolean;
  alive: boolean;
  leader: boolean;
  x: number;
  y: number;
  grid: string | null;
}

/** Ein Tod aus dem Ereignisprotokoll mit Ort (seit dem Wipe) */
export interface MapDeath {
  id: number;
  name: string;
  /** ms seit Epoche */
  at: number;
  x: number;
  y: number;
  grid: string | null;
}

/** Ein Marker aus `getMapMarkers`, soweit die App die Art kennt */
export interface MapRustMarker {
  id: number;
  /** Art laut Rust+, z. B. `VendingMachine` */
  type: string;
  /** Beschriftung der Art */
  label: string;
  /** Name aus Rust+ (z. B. eines Automaten); `null` ohne */
  name: string | null;
  x: number;
  y: number;
  /** Nur `GenericRadius`: Radius in Metern */
  radius: number | null;
}

export interface MapState {
  /** Name des aktiven Servers; `null` ohne aktiven Server */
  server: string | null;
  relayId: string | null;
  connection: { connected: boolean; text: string };
  /** `loading`: Bild wird geholt; `none`: keine Karte (kein Server, nie verbunden); `error`: Laden gescheitert */
  status: 'ok' | 'loading' | 'none' | 'error';
  /** Erklärung zu `status`, wenn keine Karte gezeigt wird */
  text: string;
  map: MapInfo | null;
  /** SteamID des gekoppelten Accounts (eigener Eintrag im Team); `null` ohne Kopplung */
  self: string | null;
  /** Team mit bekannter Position; nur mit Verbindung */
  team: MapTeamMember[];
  deaths: MapDeath[];
  markers: MapRustMarker[];
  /** Eigene Marker und Zonen dieses Servers und Wipes */
  items: MapItem[];
  /** Ebenen der Karte im Hauptfenster */
  layers: MapLayers;
}

/** Ausschnitt der Karte: Mitte in Spielkoordinaten (Meter) und Zoom in Bildschirmpixeln je Meter */
export interface MapViewport {
  x: number;
  y: number;
  zoom: number;
}

/** Karte, auf die sich eine Änderung bezieht: wechselt Server oder Wipe dazwischen, lehnt der Hauptprozess ab */
export interface MapContext {
  relayId: string;
  wipe: string;
}

/** `stale`: Der Eintrag wurde inzwischen anderswo geändert (anderes Fenster) */
export type MapItemResult = { ok: true; item: MapItem } | { ok: false; text: string; stale?: true };

/** Stand der Minimap (zweites Fenster mit derselben Karte) */
export interface MinimapState {
  /** Das Fenster ist gerade offen */
  open: boolean;
  /** Fenster-Deckkraft, 0,4 bis 1 */
  opacity: number;
  /** `false`: Die Plattform kennt keine Fenster-Deckkraft (Linux); der Wert wird nur gemerkt */
  opacitySupported: boolean;
  /** Der Ausschnitt folgt dem eigenen Spieler */
  follow: boolean;
  layers: MapLayers;
  /** Zuletzt gezeigter Ausschnitt; `null`: ganze Karte */
  view: MapViewport | null;
  /** Zählt jedes „Zurücksetzen“: die Minimap zeigt danach wieder die ganze Karte */
  resets: number;
}

export interface MinimapPatch {
  open?: boolean;
  opacity?: number;
  follow?: boolean;
  layers?: Partial<MapLayers>;
  view?: MapViewport;
}
