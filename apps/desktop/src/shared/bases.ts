// Basen mit Notizen und Türcodes (RCP-0043): Grenzen und Typen der Brücke.
// Türcodes sind Geheimnisse: Der regelmäßige Stand (`BasesState`) trägt nur ihre Bezeichnungen. Den Wert eines
// Codes enthält allein `BaseCodeSecret`, die Antwort auf „Code zeigen“ für genau einen Code.

/** Höchstzahl an Basen je Server und Wipe */
export const BASES_MAX = 20;
export const BASE_NAME_MAX = 40;
export const BASE_NOTE_MAX = 2000;
/** Höchstzahl an Türcodes je Basis */
export const CODES_MAX = 12;
export const CODE_LABEL_MAX = 40;
/**
 * Länge eines Codes in Ziffern. Codeschlösser in Rust haben nach bisherigem Wissen vier Ziffern; die App nimmt
 * 4 bis 8 an, damit eine andere Länge nicht an ihr scheitert (Annahme, siehe Spec RCP-0043).
 */
export const CODE_MIN = 4;
export const CODE_MAX = 8;
/** Höchstzahl zugeordneter Geräte und Kameras je Basis */
export const BASE_DEVICES_MAX = 30;
export const BASE_CAMERAS_MAX = 20;
/** So lange bleibt ein angezeigter Code sichtbar */
export const REVEAL_MS = 30_000;
/** So lange bleibt ein kopierter Code in der Zwischenablage */
export const CLIPBOARD_MS = 30_000;

/** `team` ist vorgesehen, hat ohne Companion-Server aber noch keine Wirkung */
export type BaseVisibility = 'own' | 'team';

/** Was die Oberfläche zum Anlegen oder Ändern einer Basis schickt */
export interface BaseInput {
  name: string;
  note: string;
  /** Eigener Marker der Karte dieses Wipes; `null`: nicht verknüpft */
  markerId: number | null;
  /** Entity-IDs gekoppelter Geräte dieses Servers */
  devices: string[];
  /** Kennungen eingetragener Kameras */
  cameras: string[];
}

/** Was die Oberfläche für einen Türcode schickt; `code` = `null` lässt beim Ändern den Wert stehen */
export interface BaseCodeInput {
  label: string;
  code: string | null;
}

export interface BaseMarkerRef {
  id: number;
  name: string;
  grid: string | null;
  /** Position in Spielkoordinaten (Meter), für den Sprung zur Karte */
  x: number;
  y: number;
}

export interface BaseDeviceRef {
  entityId: string;
  /** Name aus der Kopplung bzw. eigener Name; ohne gekoppeltes Gerät die Entity-ID */
  name: string;
  /** Art laut Kopplung (`Smart Switch`, `Smart Alarm`, `Storage Monitor`); `null`: nicht mehr gekoppelt */
  type: string | null;
}

export interface BaseCameraRef {
  id: string;
  /** Eigener Name der Kamera; `null`: nicht mehr eingetragen */
  name: string | null;
}

/** Ein Türcode ohne seinen Wert */
export interface BaseCodeLabel {
  id: number;
  label: string;
}

export interface BaseSummary {
  id: number;
  name: string;
  note: string;
  marker: BaseMarkerRef | null;
  codes: BaseCodeLabel[];
  devices: BaseDeviceRef[];
  cameras: BaseCameraRef[];
  visibility: BaseVisibility;
  /** ms seit Epoche */
  createdAt: number;
  updatedAt: number;
}

/** Stand der Ansicht „Basen“: ohne Werte von Türcodes */
export interface BasesState {
  /** Name des aktiven Servers; `null` ohne aktiven Server */
  server: string | null;
  relayId: string | null;
  /** Kennung des Wipes, zu dem die Basen gehören; `null`: noch nie mit dem Server verbunden */
  wipe: string | null;
  bases: BaseSummary[];
  /** Basen des letzten Wipes, die sich übernehmen lassen (Name noch nicht vergeben); 0: nichts zu übernehmen */
  previous: number;
  /** Basen früherer Wipes dieses Servers, die noch gespeichert sind (ohne Türcodes, sobald der neue Wipe bestätigt ist) */
  older?: number;
  /**
   * Woher der Wipe stammt: `live` aus der bestehenden Verbindung, `last` der zuletzt bestätigte (keine Verbindung),
   * `pending` verbunden, aber die Serverinfo fehlt noch (dann wird nichts geschrieben und kein Code gezeigt)
   */
  known?: 'live' | 'last' | 'pending';
  /** Auswahl für das Formular: eigene Marker dieses Wipes, gekoppelte Geräte, eingetragene Kameras */
  choices: { markers: BaseMarkerRef[]; devices: BaseDeviceRef[]; cameras: BaseCameraRef[] };
}

/** Server und Wipe, auf die sich eine Anfrage bezieht: wechselt eines dazwischen, lehnt der Hauptprozess ab */
export interface BaseContext {
  relayId: string;
  wipe: string;
}

export type BaseResult = { ok: true; id: number } | { ok: false; text: string };
/** Antwort auf „Code zeigen“: der einzige Typ der Brücke, der den Wert eines Türcodes trägt */
export type BaseCodeSecret = { ok: true; code: string } | { ok: false; text: string };
