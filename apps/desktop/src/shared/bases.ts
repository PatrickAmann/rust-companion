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

/** `own`: privat, nur auf diesem PC; `team`: geteilt am Companion-Server (RCP-0055) */
export type BaseVisibility = 'own' | 'team';

/**
 * Text der Rückfrage beim ersten Teilen eines Türcodes (RCP-0055). Steht hier, damit Oberfläche und Tests denselben
 * Wortlaut nehmen.
 */
export const SHARE_CODE_WARNING = [
  'Ein geteilter Code liegt danach auf dem Companion-Server und ist für alle aktuellen Teammitglieder auf diesem Rust-Server abrufbar.',
  'Wer den Companion-Server betreibt, kann ihn lesen.',
  'Ein entferntes Mitglied kann ihn noch bis zu 24 Stunden abrufen und kennt ihn ohnehin, wenn es ihn je angezeigt hat: Teilen lässt sich nicht zurückholen.',
  'Empfehlung: Ändere die Codes im Spiel, wenn jemand das Team verlässt.',
];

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
  /**
   * RCP-0055: geteilter Code am Companion-Server (`id` ist dann seine Kennung dort); fehlt: privat auf diesem PC.
   * `lastViewed`: letzter Abruf im Klartext durch dich oder ein sichtbares Teammitglied.
   */
  shared?: { lastViewed: { by: string; at: number } | null; updatedBy: string | null };
}

/** RCP-0055: eine geteilte Basis am Companion-Server */
export interface BaseShared {
  /** Kennung der Basis am Companion-Server */
  id: number;
  /** Lokaler Anker einer eigenen geteilten Basis (Geräte, Kameras, private Codes); `null`: keiner */
  anchor: number | null;
  /** Besitzer; `null`: du */
  owner: string | null;
  /** Ändern und Codes abrufen geht (eigene oder frische Team-Beziehung zum Besitzer) */
  writable: boolean;
  /** Warum gerade nicht änderbar oder abrufbar; `null`: geht */
  readOnly: string | null;
  /** Eigene geteilte Basis, die der Companion-Server nicht mehr kennt (gelöscht, gesperrt, aufgeräumt) */
  missing: boolean;
  /** Wer zuletzt geändert hat (`null`: du oder unbekannt) */
  updatedBy: string | null;
}

/** RCP-0055: Stand der geteilten Basen in der Ansicht */
export interface BasesTeamState {
  /** Per Steam am Companion-Server angemeldet (sonst gibt es keine geteilten Basen) */
  available: boolean;
  /** Erklärung oder Problem (nicht erreichbar, keine Team-Meldung …); `null`: alles gut */
  text: string | null;
  /** Der Stand ist frisch abgerufen (sonst nur lesen) */
  live: boolean;
  /** Zeitpunkt des letzten gelungenen Abrufs */
  at: number | null;
  /** Schalter „Basen von Teammitgliedern zeigen“ */
  showTeam: boolean;
  /** Die Rückfrage zum Teilen eines Codes ist bestätigt */
  acknowledged: boolean;
  /** Eigene geteilte Basen in diesem Wipe und Höchstzahl */
  own: number;
  max: number;
  /** Der Companion-Server kann Codes lesen (Schlüssel vorhanden) */
  codesReadable: boolean;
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
  /** RCP-0055: geteilte Basis (eigene oder eines Teammitglieds) */
  shared?: BaseShared;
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
  /** RCP-0055: geteilte Basen am Companion-Server; fehlt ohne Companion-Modul */
  team?: BasesTeamState;
}

/** Server und Wipe, auf die sich eine Anfrage bezieht: wechselt eines dazwischen, lehnt der Hauptprozess ab */
export interface BaseContext {
  relayId: string;
  wipe: string;
}

export type BaseResult = { ok: true; id: number } | { ok: false; text: string };
/** Antwort auf „Code zeigen“: der einzige Typ der Brücke, der den Wert eines Türcodes trägt */
export type BaseCodeSecret = { ok: true; code: string } | { ok: false; text: string };

/**
 * Antwort auf einen Wechsel der Sichtbarkeit (RCP-0055). `ask`: die Oberfläche muss erst fragen: `marker` (die Basis
 * zeigt auf einen privaten Marker: mitteilen oder Verknüpfung lösen), `confirm` (Rückfrage beim ersten Teilen eines
 * Codes, Text `SHARE_CODE_WARNING`).
 */
export type BaseShareResult = { ok: true; text?: string } | { ok: false; text: string; ask?: 'marker' | 'confirm' };

/** Wie eine Basis beim Teilen mit ihrem privaten Marker umgeht */
export type BaseMarkerChoice = 'share' | 'unlink';

/** Was die Oberfläche für eine geteilte Basis schickt (Geräte und Kameras nur bei eigenen, sie bleiben lokal) */
export interface SharedBaseInput {
  name: string;
  note: string;
  /** Geteilter Marker der Karte (negative ID der App) oder `null` */
  markerId: number | null;
  devices?: string[];
  cameras?: string[];
}
