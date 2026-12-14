// Brücke zwischen Hauptprozess und Oberfläche: Typen und Kanalnamen. Keine Geheimnisse (Tokens bleiben im Hauptprozess).
import type {
  AutomationOptions,
  AutomationState,
  OilRigKind,
  RuleInput,
  SceneInput,
  SceneRunResult,
} from './automation.js';
import type {
  BaseCodeInput,
  BaseCodeSecret,
  BaseContext,
  BaseInput,
  BaseMarkerChoice,
  BaseResult,
  BaseShareResult,
  BasesState,
  BaseVisibility,
  SharedBaseInput,
} from './bases.js';
import type { MapItem, MapItemInput } from './mapitems.js';
import type { CameraViewMode } from './camera-paint.js';
import type { OnboardingPatch, OnboardingState } from './onboarding.js';

export interface AppInfo {
  version: string;
  /** Ordner mit Datenbank, Log und Electron-Profil */
  dataDir: string;
  platform: string;
  /** Probe-Daten statt Facepunch (nur ungepackt mit `RC_DESKTOP_FAKE=1`) */
  fake: boolean;
  /** Der Start der App ist nicht ganz gelungen (RCP-0045): fester Text für die Oberfläche, Näheres steht im Log */
  startError?: string;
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
  /** „Zuletzt gespielt“ aus der Serverliste des Rust-Clients (ms seit Epoche); nur mit eingeschalteter Erkennung (RCP-0037) */
  lastPlayed?: number;
}

/** Dateien des Rust-Clients lesen: Server erkennen (RCP-0037) und Kämpfe auswerten (RCP-0048) */
export interface AutoServerState {
  /** Hauptschalter „Log des Rust-Clients lesen“; aus: kein Dateizugriff */
  enabled: boolean;
  /** „Aktiven Server automatisch erkennen“ (wirkt nur mit `enabled`) */
  detect: boolean;
  /** „Kämpfe auswerten“ (wirkt nur mit `enabled`) */
  fights: boolean;
  /** Von Hand eingetragener Ordner des Rust-Clients; leer: die App sucht selbst */
  rustDir: string;
  /** Ordner, den die App gerade beobachtet; `null`: keiner gefunden oder ausgeschaltet */
  found: string | null;
  /** `no-folder`: Rust-Ordner fehlt, `no-log`: `output_log.txt` fehlt, `no-menu`: Serverliste des Clients fehlt */
  status: 'off' | 'ok' | 'no-folder' | 'no-log' | 'no-menu';
}

export type AutoServerResult = { ok: true; state: AutoServerState } | { ok: false; text: string };

/**
 * Ergebnis von „Ordner wählen …“ (RCP-0048): übernommen (mit Hinweis, wenn die App den Rust-Ordner unter oder über
 * dem gewählten gefunden hat), abgebrochen (`cancelled`, nichts geändert) oder abgelehnt.
 */
export type RustDirPickResult =
  { ok: true; state: AutoServerState; text: string } | { ok: false; text: string; cancelled?: boolean };

/** Zeitraum der Ansicht „Kämpfe“ (RCP-0048): seit dem Wipe, seit Mitternacht, seit dem Start des Rust-Clients */
export type FightsPeriod = 'wipe' | 'today' | 'session';
export const FIGHTS_PERIODS: readonly FightsPeriod[] = ['wipe', 'today', 'session'];

/** Umschalter der Ansicht „Kämpfe“ (RCP-0050): andere Spieler, Fallen/Geschütze/NPCs, beides */
export type FightsScope = 'players' | 'env' | 'all';
export const FIGHTS_SCOPES: readonly FightsScope[] = ['players', 'env', 'all'];

/** Kategorie einer Umweltquelle (RCP-0050) */
export type FightEnvCategory = 'trap' | 'npc' | 'other';

/** Umweltquelle: technische Bezeichnung des Spiels, lesbarer Name, Kategorie */
export interface FightSource {
  id: string;
  label: string;
  category: FightEnvCategory;
}

/**
 * Zuweisung von Hand an einem Kampf (RCP-0050). `active`: der Name gilt; `uncertain`: er gilt, aber die Kennung gehörte
 * vorher oder später laut Todesmeldung jemand anderem; `suspended`: ausgesetzt (Kampf liegt jenseits eines
 * Widerspruchs); `overridden`: eine Todesmeldung nennt hier einen anderen Spieler; `confirmed`: sie nennt denselben
 */
export interface FightAssignmentMark {
  name: string;
  state: 'active' | 'uncertain' | 'suspended' | 'overridden' | 'confirmed';
}

/** Trefferzonen, wie die Ansicht sie zusammenfasst */
export type FightZoneId = 'head' | 'chest' | 'arm' | 'stomach' | 'leg' | 'other';

/** Ein Treffer aus dem Kampf-Log; Waffe, Munition, Zone und `info` sind die technischen Bezeichnungen des Spiels */
export interface FightHit {
  /** ms seit Epoche */
  at: number;
  /** `true`: mein Treffer, `false`: Treffer auf mich */
  out: boolean;
  weapon: string;
  ammo: string;
  area: string;
  /** Meter */
  distance: number | null;
  oldHp: number;
  newHp: number;
  /** `killed`, `wounded` oder leer */
  info: string;
}

/** Ein Kampf: Treffer zwischen mir und demselben Gegner, höchstens 30 s auseinander; oder ein Tod ohne Kampf-Log */
export interface FightSummary {
  id: string;
  /** ms seit Epoche */
  start: number;
  durationMs: number;
  /** Name des Gegners oder „Unbekannt #n“; leer bei einem Tod ohne Spieler */
  opponent: string;
  /** Verweis in die Gegnerliste; `null` bei einem Tod ohne Spieler */
  opponentKey: string | null;
  /**
   * Woher der Name stammt: Todesmeldung dieses Kampfes, eines anderen Todes derselben Verbindung, einer stabilen
   * Kennung im Wipe (RCP-0050), von Hand zugewiesen (RCP-0050), oder kein Name
   */
  named: 'death' | 'earlier' | 'stable' | 'assigned' | null;
  /** Gegenseite: Spieler, Umweltquelle (RCP-0050) oder keine (Tod ohne erkannte Ursache) */
  kind: 'player' | 'env' | 'none';
  /** Umweltquelle (nur `kind` `env`) */
  source: FightSource | null;
  /** Zuweisung von Hand für die Kennung dieses Kampfes, falls es eine gibt */
  assignment: FightAssignmentMark | null;
  /** „Zuweisen …“ ist möglich (unbekannter oder von Hand benannter Spieler) */
  canAssign: boolean;
  /** Getötete Gegner in diesem Kampf (in aller Regel 0 oder 1) */
  kills: number;
  death: boolean;
  /** Text der Todesmeldung, wenn sie keinen Spieler nennt */
  cause: string | null;
  /** Es gibt Treffer aus einem Kampf-Log (sonst nur die Todesmeldung) */
  hasHits: boolean;
  dealt: number;
  taken: number;
  hitsOut: number;
  hitsIn: number;
  /** Prägende Waffe: beim Tod die des Gegners, sonst die eigene mit dem meisten Schaden */
  weapon: string | null;
  /** Distanz des entscheidenden Treffers, sonst die mittlere (Meter) */
  distance: number | null;
  maxDistance: number | null;
  /** Zone des tödlichen Treffers */
  area: string | null;
  /** Eigene Schüsse, die laut Log an Deckung endeten */
  cover: number;
  woundedOut: number;
  woundedIn: number;
  /** Der Gegner lässt sich an „Spieler & Tracker“ übergeben (Name bekannt, Battlemetrics-Modul eingerichtet) */
  canTrack: boolean;
  /** Ort des Todes aus der Session-Statistik (Spielkoordinaten); `null`: unbekannt */
  place: { x: number; y: number } | null;
}

export interface FightOpponent {
  key: string;
  /** Name oder „Unbekannt #n“ */
  name: string;
  anon: boolean;
  /** So oft habe ich ihn getötet / hat er mich getötet */
  kills: number;
  deaths: number;
  dealt: number;
  taken: number;
  /** Seine Waffen (technische Bezeichnungen), häufigste zuerst, höchstens drei */
  weapons: string[];
  /** Letzte Begegnung, ms seit Epoche */
  lastAt: number;
  canTrack: boolean;
  /** Name von Hand zugewiesen (RCP-0050) */
  assigned: boolean;
  /** Eine Zuweisung dieser Zeile ist unsicher oder teilweise ausgesetzt (Widerspruch) */
  uncertain: boolean;
  /** „Zuweisen …“ ist möglich */
  canAssign: boolean;
  /** Die Zeile gilt für eine stabile Kennung (RCP-0050) */
  stable: boolean;
}

/** Eine Umweltquelle in der Auswertung „Umwelt“ (RCP-0050) */
export interface FightSourceRow extends FightSource {
  /** Schaden durch die Quelle / an der Quelle */
  taken: number;
  dealt: number;
  /** Tode durch sie, von mir erlegt */
  deaths: number;
  kills: number;
  hitsIn: number;
  hitsOut: number;
  lastAt: number;
}

/** Was die App über die Kennungen `player_<Zahl>` dieses Servers im laufenden Wipe weiß (RCP-0050) */
export interface FightIdsInfo {
  /** Belegte Paarungen Kennung ↔ Spieler (Todesmeldungen, die das Kampf-Log eindeutig zuordnet) */
  pairings: number;
  /** Kennungen mit mindestens zwei Belegen */
  repeated: number;
  /** Kennungen, die als stabil gelten */
  stable: number;
  /** Kennungen mit Widerspruch (später ein anderer Spieler) */
  contradictions: number;
  /** Zuweisungen von Hand in diesem Wipe */
  assignments: number;
}

export interface FightWeapon {
  weapon: string;
  hits: number;
  damage: number;
  headHits: number;
  avgDistance: number | null;
}

export interface FightsState {
  server: string | null;
  relayId: string | null;
  /**
   * Quelle: `off` Auswertung aus, `no-folder` Rust-Ordner nicht gefunden, `no-log` keine `output_log.txt`,
   * `no-menu` die Erkennung ist an, aber die Serverliste des Clients fehlt (Kämpfe lassen sich keinem Server
   * zuordnen und werden verworfen), `reading` die App liest das Log mit
   */
  source: 'off' | 'no-folder' | 'no-log' | 'no-menu' | 'reading';
  /** Zeitstempel des letzten gelesenen Kampf-Logs seit dem Start der App; `null`: noch keines */
  lastLogAt: number | null;
  /**
   * Zeitstempel des letzten Kampf-Logs (oder der letzten Todesmeldung) seit dem Start der App, das die App verworfen
   * hat, weil die Verbindung des Clients keinem gekoppelten Server zuzuordnen war; `null`: keines
   */
  droppedAt: number | null;
  period: FightsPeriod;
  /** Beginn des Zeitraums; `null`: unbekannt (Wipe-Zeit oder Start des Clients nicht bekannt) */
  from: number | null;
  totals: {
    kills: number;
    killsNamed: number;
    deaths: number;
    deathsNamed: number;
    dealt: number;
    taken: number;
    hitsOut: number;
    hitsIn: number;
    headOut: number;
    woundedOut: number;
    woundedIn: number;
  };
  /** Neueste zuerst, höchstens `limit` */
  fights: FightSummary[];
  fightCount: number;
  /** Nach letzter Begegnung */
  opponents: FightOpponent[];
  /** Eigene Waffen nach Schaden */
  weapons: FightWeapon[];
  /** Treffer je Zone: meine (`out`) und auf mich (`in`) */
  zones: { zone: FightZoneId; out: number; in: number }[];
  /** Gespeicherte Treffer und Tode über alle Server (für „Kampf-Daten löschen“) */
  stored: { hits: number; deaths: number };
  /** Umschalter (RCP-0050); Liste, Kennzahlen, Waffen und Zonen gelten für ihn */
  scope: FightsScope;
  /** Umweltquellen nach letzter Begegnung (leer bei `players`) */
  sources: FightSourceRow[];
  /** Begegnungen je Umschalter im Zeitraum (für die Zahlen am Umschalter) */
  scopeCounts: Record<FightsScope, number>;
  ids: FightIdsInfo;
}

/** Auswahl und Auskunft für „Zuweisen …“ (RCP-0050) */
export interface FightAssignInfo {
  /** Bezeichnung des Ziels, wie die Ansicht sie zeigt („Unbekannt #3“, zugewiesener Name) */
  label: string;
  /** Kennungen, für die die Zuweisung gälte (mehr als eine bei einer zusammengefassten Zeile) */
  kennungen: number;
  /** Bestehende Zuweisung */
  current: { name: string; via: 'opponent' | 'tracked' | 'name'; state: FightAssignmentMark['state'] } | null;
  /** Belege dieser Kennung(en) in diesem Wipe */
  evidence: {
    pairings: number;
    connections: number;
    /** Abstand zwischen erstem und letztem Beleg (ms) */
    spanMs: number;
    contradiction: boolean;
    stable: boolean;
    /** Name aus den Belegen (jüngster), falls es welche gibt */
    name: string | null;
  };
  server: FightIdsInfo;
  /** Bekannte Gegner dieses Servers (Namen aus Todesmeldungen), ohne SteamID */
  opponents: { key: string; name: string }[];
  /** Getrackte Spieler (nur Namen und BM-Spieler-ID); `null`: Battlemetrics-Modul nicht eingerichtet */
  tracked: { id: string; name: string }[] | null;
}

/** Auswahl beim Zuweisen: bekannter Gegner (`n<Nummer>`), getrackter Spieler (BM-ID) oder freier Name */
export type FightAssignChoice =
  { kind: 'opponent'; key: string } | { kind: 'tracked'; id: string } | { kind: 'name'; name: string };

export interface FightHits {
  /** In zeitlicher Folge, höchstens 60 */
  hits: FightHit[];
  total: number;
  /** Zeitpunkt des letzten Treffers des Kampfes (Bezug für „−32 s“) */
  end: number;
  opponent: string;
}

/** Eingabe für „Spieler hinzufügen“ im Tracker: die SteamID aus der Todesmeldung, nur auf Klick des Nutzers */
export type FightTrackResult = { ok: true; input: string } | { ok: false; text: string };

/** Hinweis auf eine neue Version (RCP-0038) */
export interface UpdateState {
  /** „Nach neuer Version suchen“ */
  enabled: boolean;
  /** Neuere Version mit Desktop-ZIP, die nicht ausgeblendet ist */
  available: { version: string } | null;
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
  | {
      ok: true;
      steamName: string;
      expiresAt: number;
      /**
       * RCP-0060: als Betreiber erneuert die App im selben Zug den Account am Companion-Server (gleiche SteamID);
       * Ergebnis dieses zweiten Teils, ohne Angabe: nicht versucht
       */
      server?: { ok: boolean; text: string };
    }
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
  /** `updatedAt`: bearbeiteter Stand (Team-Einträge, RCP-0054: weicht er am Server ab, wird nicht gelöscht) */
  deleteMapItem(ctx: MapContext, id: number, updatedAt?: number | null): Promise<ActionResult>;
  /** Schaltet Ebenen der Karte im Hauptfenster und liefert den neuen Stand */
  setMapLayers(patch: Partial<MapLayers>): Promise<MapLayers>;
  /** Minimap (eigenes Fenster): offen, Deckkraft, Mitlaufen, Ebenen, Ausschnitt */
  minimap(): Promise<MinimapState>;
  /** Öffnet oder schließt die Minimap bzw. ändert ihre Einstellungen; liefert den neuen Stand */
  setMinimap(patch: MinimapPatch): Promise<MinimapState>;
  /** Holt das Fenster der Minimap in Standardgröße auf den Hauptbildschirm zurück */
  resetMinimap(): Promise<MinimapState>;
  /** Session-Statistik des aktiven Servers (siehe `StatsState`); ohne Angabe der laufende Wipe, ganzer Zeitraum */
  stats(query?: StatsQuery): Promise<StatsState>;
  /** Löscht die Statistik eines Wipes (ID aus `StatsState.wipes`) samt Wegen und Todesorten */
  resetStats(wipeId: number): Promise<ActionResult>;
  /** Wege und Todes-Heatmap zur gezeigten Karte, für die Anzeige ausgedünnt; nur abrufen, wenn die Ebene an ist */
  mapTracks(ctx: MapContext, want: { paths: boolean; heat: boolean }): Promise<MapTracks>;
  /** Zeitraum und ausgeblendete Mitglieder der Ebene „Wege“ (gilt für Karte und Minimap) */
  setMapPaths(patch: Partial<MapPathOptions>): Promise<MapPathOptions>;
  /** Kameras des aktiven Servers (Liste des Nutzers, ohne Bilder) */
  cameras(): Promise<CamerasState>;
  /** Trägt eine Kamera ein; `name` leer: die Kennung ist der Name */
  addCamera(relayId: string, id: string, name: string): Promise<ActionResult>;
  renameCamera(relayId: string, id: string, name: string): Promise<ActionResult>;
  removeCamera(relayId: string, id: string): Promise<ActionResult>;
  /** Verschiebt eine Kamera in der Liste um einen Platz (`-1` nach vorn, `1` nach hinten) */
  moveCamera(relayId: string, id: string, by: -1 | 1): Promise<ActionResult>;
  /** Letztes Vorschaubild einer Kamera; `null`: keines */
  cameraThumb(relayId: string, id: string): Promise<CameraImage | null>;
  /** Zeigt die Kamera in diesem Fenster live (höchstens eine zur Zeit, über alle Fenster) */
  openCamera(relayId: string, id: string): Promise<ActionResult>;
  /** Beendet die Live-Ansicht dieses Fensters */
  closeCamera(): Promise<void>;
  /**
   * Stand der Live-Ansicht und, wenn neuer als `since`, das Bild. Die Oberfläche fragt in kurzem Takt, solange die
   * Ansicht sichtbar ist; bleibt die Frage einige Sekunden aus, bestellt der Hauptprozess das Abo ab.
   */
  cameraFrame(since: number, view?: CameraViewMode): Promise<CameraLive>;
  /** Schwenkt die gezeigte Kamera (Mausbewegung in Einheiten von Rust+; rechts und oben positiv) */
  cameraInput(dx: number, dy: number): Promise<ActionResult>;
  /** Automatische Erkennung des aktiven Servers: Einstellung und Stand */
  autoServer(): Promise<AutoServerState>;
  /** Schaltet die Erkennung bzw. trägt den Rust-Ordner ein (leer: selbst suchen); der Ordner wird geprüft */
  setAutoServer(patch: {
    enabled?: boolean;
    detect?: boolean;
    fights?: boolean;
    rustDir?: string;
  }): Promise<AutoServerResult>;
  /** Ansicht „Kämpfe“ (RCP-0048): Auswertung für den aktiven Server, ohne Dateizugriff */
  fights(query?: { period?: FightsPeriod; limit?: number; scope?: FightsScope }): Promise<FightsState>;
  /** Treffer eines Kampfes aus dem letzten Stand von `fights` */
  fightHits(id: string, period: FightsPeriod): Promise<FightHits | null>;
  /** „Tracken“ an einem Gegner: liefert die Eingabe für „Spieler hinzufügen“; trackt nichts */
  fightTrack(opponentKey: string): Promise<FightTrackResult>;
  /** „Kampf-Daten löschen“: alle gespeicherten Treffer und Tode, für alle Server */
  clearFights(): Promise<ActionResult>;
  /** „Zuweisen …“ (RCP-0050): Auswahl und Auskunft zu einem Kampf (`id`) oder einer Zeile der Gegnerliste (`key`) */
  fightAssignInfo(key: string, period: FightsPeriod): Promise<FightAssignInfo | null>;
  /** Weist der Kennung hinter `key` einen Spieler zu (ersetzt eine bestehende Zuweisung) */
  fightAssign(key: string, period: FightsPeriod, choice: FightAssignChoice): Promise<ActionResult>;
  /** Hebt die Zuweisung(en) hinter `key` auf */
  fightUnassign(key: string, period: FightsPeriod): Promise<ActionResult>;
  /**
   * Öffnet die Ordnerauswahl des Systems für den Rust-Ordner; den Pfad liefert der Dialog im Hauptprozess, die
   * Oberfläche löst nur aus. Geprüft wie das Textfeld.
   */
  pickRustDir(): Promise<RustDirPickResult>;
  /** Hinweis auf eine neue Version */
  update(): Promise<UpdateState>;
  setUpdateCheck(enabled: boolean): Promise<UpdateState>;
  /** „Für diese Version nicht mehr anzeigen“ */
  dismissUpdate(): Promise<UpdateState>;
  /** Öffnet die Release-Seite der gemeldeten Version im Browser; die Adresse baut der Hauptprozess selbst */
  openRelease(): Promise<boolean>;
  /**
   * Spieler und Tracker über Battlemetrics (RCP-0041): letzter Stand, ohne eigene Anfrage. `open`: die Ansicht wurde
   * gerade geöffnet; mit Companion-Server (RCP-0051) fragt die App dann den Server (höchstens alle 10 s). `viewing`:
   * der Abruf kommt aus der geöffneten Ansicht (RCP-0053: nur dann holt die App die Online-Liste vom Server).
   */
  tracker(open?: boolean, viewing?: boolean): Promise<TrackerState>;
  /**
   * RCP-0053, nur mit Companion-Server: „Einträge von Teammitgliedern zeigen“ (gemerkt in `rust_state`); wirkt nur
   * auf die Anzeige der Liste
   */
  setTrackerShowTeam(on: boolean): Promise<ActionResult>;
  /** „Lokale Liste übernehmen“ (RCP-0053): legt die Spieler der eigenen Liste samt Gruppen am Server an */
  adoptTrackerList(): Promise<ActionResult>;
  /** Das Angebot „Lokale Liste übernehmen“ nicht mehr zeigen */
  dismissTrackerAdopt(): Promise<ActionResult>;
  /** Companion-Server (RCP-0051): Adresse und Stand, nie das Token */
  companion(): Promise<CompanionState>;
  /** Prüft Adresse und Geräte-Token mit einer Anfrage und hinterlegt sie; ersetzt einen hinterlegten Server */
  setCompanion(address: string, token: string): Promise<ActionResult>;
  removeCompanion(): Promise<ActionResult>;
  /** Fragt den hinterlegten Server sofort erneut (Info und Trackerliste) */
  checkCompanion(): Promise<ActionResult>;
  /**
   * Anmeldung per Steam am Server unter `address` (RCP-0052): öffnet das Anmelde-Fenster und löst danach das
   * Geräte-Token ein. `device`: Name dieses Geräts am Server (leer: „Desktop-App“). RCP-0060: ohne Beitrittscode;
   * lehnt der Server ab (nicht im Team, älterer Server mit Beitrittscode), steht `refusal` in der Antwort und im
   * Stand. Nur im Hauptfenster.
   */
  companionLogin(address: string, device: string): Promise<CompanionLoginResult>;
  /** Hinweis einer abgelehnten Anmeldung verwerfen (RCP-0060) */
  companionCancel(): Promise<ActionResult>;
  /** Abmelden: widerruft dieses Gerät am Server und löscht das Token in der App (nur im Hauptfenster) */
  companionLogout(): Promise<ActionResult>;
  /** Widerruft ein anderes eigenes Gerät am Server (Nummer aus `CompanionState.account.devices`; nur Hauptfenster) */
  revokeCompanionDevice(id: number): Promise<ActionResult>;
  /** RCP-0057: Stand „Server einrichten“ (fragt den Server höchstens alle 30 s); nur im Hauptfenster */
  serverSetup(): Promise<ServerSetupState>;
  /**
   * RCP-0057: koppelt einen Rust+-Account am Companion-Server: öffnet das Facepunch-Fenster (eigene Anmeldung für den
   * Server) und übergibt das Ergebnis einmal an den Server. `allowOther`: ausdrücklich einen anderen Steam-Account als
   * den eigenen koppeln. Nur im Hauptfenster.
   */
  serverSetupLink(allowOther: boolean): Promise<ServerSetupResult>;
  /** RCP-0057: entkoppelt einen Account am Companion-Server (Kennung aus `ServerSetupState.accounts`) */
  serverSetupUnlink(id: number): Promise<ActionResult>;
  /** RCP-0057: setzt den Haupt-Account am Companion-Server */
  serverSetupMain(id: number): Promise<ActionResult>;
  /** RCP-0057: setzt den aktiven Rust-Server am Companion-Server */
  serverSetupServer(id: number): Promise<ActionResult>;
  /**
   * RCP-0059: Piscord am Companion-Server an/aus; `code` (nur mit `enabled`): Bot-Code aus Piscord, ein Geheimnis, geht
   * einmal an den Server und kommt nie zurück. Nur im Hauptfenster.
   */
  serverSetupPiscord(enabled: boolean, code?: string): Promise<ActionResult>;
  /** RCP-0059: Automatik des aktiven Servers am Companion-Server an/aus. Nur im Hauptfenster. */
  serverSetupAuto(enabled: boolean): Promise<ActionResult>;
  /** Verlauf eines getrackten Spielers (BM-Spieler-ID); `null`: nicht getrackt oder Modul aus */
  trackerHistory(playerId: string): Promise<TrackerHistory | null>;
  /** Prüft den Battlemetrics-Token und hinterlegt ihn; er kommt nie zurück an die Oberfläche */
  setBmToken(token: string): Promise<ActionResult>;
  removeBmToken(): Promise<ActionResult>;
  /** Öffnet die Token-Seite von Battlemetrics im Browser; die Adresse steht fest im Hauptprozess */
  openBmTokens(): Promise<boolean>;
  /** Sucht Battlemetrics-Server nach Namen (eine Anfrage) */
  searchBmServers(query: string): Promise<BmSearchResult>;
  /** Ordnet dem aktiven Server einen Battlemetrics-Server zu (ID oder Adresse von battlemetrics.com) */
  assignBmServer(ref: string): Promise<ActionResult>;
  /** Trackt einen Spieler (BM-Spieler-ID oder Adresse) in einer Gruppe; leer: „Allgemein“ */
  trackPlayer(ref: string, group: string): Promise<ActionResult>;
  /** „Spieler hinzufügen“ (RCP-0046): SteamID64, Steam-Profiladresse, BM-ID, BM-Adresse oder Name */
  addTrackedPlayer(input: string, group: string): Promise<TrackerAddResult>;
  /** Eigener Steam-Web-API-Schlüssel (RCP-0047): nur „hinterlegt/nicht hinterlegt“, nie der Wert */
  steamKey(): Promise<SteamKeyState>;
  /** Prüft den Schlüssel mit einer Anfrage und hinterlegt ihn */
  setSteamKey(key: string): Promise<ActionResult>;
  removeSteamKey(): Promise<ActionResult>;
  /** Öffnet die Seite, auf der Steam den eigenen Schlüssel ausstellt (feste Adresse) */
  openSteamKeys(): Promise<boolean>;
  /** Trackt einen Kandidaten aus der letzten Antwort von `addTrackedPlayer` (BM-Spieler-ID) */
  pickTrackedPlayer(playerId: string, group: string): Promise<ActionResult>;
  /** Entfernt einen Spieler aus einer Gruppe; `groupKey` `null`: aus allen */
  untrackPlayer(playerId: string, groupKey: string | null): Promise<ActionResult>;
  removeTrackerGroup(groupKey: string): Promise<ActionResult>;
  renameTrackerGroup(groupKey: string, name: string): Promise<ActionResult>;
  moveTrackedPlayer(playerId: string, groupKey: string, toGroup: string): Promise<ActionResult>;
  /** Szenen, Regeln, Zeitpläne, Hotkeys und Oil-Rig-Timer des aktiven Servers (RCP-0042) */
  automation(): Promise<AutomationState>;
  /** Legt eine Szene an (`id` = `null`) oder ändert sie; die Schalter gehören zum aktiven Server */
  saveScene(relayId: string, id: number | null, input: SceneInput): Promise<ActionResult>;
  deleteScene(relayId: string, id: number): Promise<ActionResult>;
  /** Führt die Szene aus: schaltet nacheinander, überspringt passende Schalter, meldet das Gesamtergebnis */
  runScene(relayId: string, id: number): Promise<SceneRunResult>;
  saveRule(relayId: string, id: number | null, input: RuleInput): Promise<ActionResult>;
  deleteRule(relayId: string, id: number): Promise<ActionResult>;
  setRuleEnabled(relayId: string, id: number, on: boolean): Promise<ActionResult>;
  /** Markiert einen Smart Alarm als Oil-Rig-Empfänger; `null` hebt es auf */
  setOilRig(relayId: string, entityId: string, kind: OilRigKind | null): Promise<ActionResult>;
  setAutomationOptions(patch: Partial<AutomationOptions>): Promise<AutomationOptions>;
  /** Hebt die Pause der globalen Bremse auf */
  resumeRules(): Promise<ActionResult>;
  /** Basen des aktiven Servers und des laufenden Wipes (RCP-0043); ohne Werte von Türcodes */
  bases(): Promise<BasesState>;
  saveBase(ctx: BaseContext, id: number | null, input: BaseInput): Promise<BaseResult>;
  deleteBase(ctx: BaseContext, id: number): Promise<ActionResult>;
  /** Der Wert eines Türcodes geht nur hinein; `code` = `null` lässt ihn beim Ändern stehen */
  saveBaseCode(ctx: BaseContext, baseId: number, codeId: number | null, input: BaseCodeInput): Promise<ActionResult>;
  deleteBaseCode(ctx: BaseContext, baseId: number, codeId: number): Promise<ActionResult>;
  /** „Code zeigen“: die einzige Antwort der Brücke mit einem Geheimnis, für genau einen Code, nur im Hauptfenster */
  revealBaseCode(ctx: BaseContext, baseId: number, codeId: number): Promise<BaseCodeSecret>;
  /** Kopiert im Hauptprozess in die Zwischenablage (der Wert kommt nicht in die Oberfläche); sie wird später geleert */
  copyBaseCode(ctx: BaseContext, baseId: number, codeId: number): Promise<ActionResult>;
  /** Übernimmt Name und Notiz der Basen des letzten Wipes, nie die Codes */
  adoptBases(ctx: BaseContext): Promise<ActionResult>;
  dropPreviousBases(ctx: BaseContext): Promise<ActionResult>;
  /**
   * RCP-0055: Sichtbarkeit einer Basis: `local` (ID der privaten Basis) → `team`, oder `remote` (ID am Companion-Server)
   * → `own`. `marker`: wie mit einem privaten Marker umgehen (nach `ask: 'marker'`)
   */
  setBaseVisibility(
    ctx: BaseContext,
    from: 'local' | 'remote',
    id: number,
    visibility: BaseVisibility,
    marker?: BaseMarkerChoice,
  ): Promise<BaseShareResult>;
  /** Code teilen (`team`: lokaler Anker und privater Code) oder zurückholen (`own`: IDs am Server); `ack` nach Rückfrage */
  setBaseCodeVisibility(
    ctx: BaseContext,
    baseId: number,
    codeId: number,
    visibility: BaseVisibility,
    ack: boolean,
  ): Promise<BaseShareResult>;
  saveSharedBase(ctx: BaseContext, remoteId: number, input: SharedBaseInput): Promise<ActionResult>;
  deleteSharedBase(ctx: BaseContext, remoteId: number): Promise<ActionResult>;
  /** Geteilter Code: anlegen (`codeId` `null`, nur mit `ack`) oder ändern; der Wert geht nur hinein */
  saveSharedCode(
    ctx: BaseContext,
    remoteBaseId: number,
    codeId: number | null,
    input: BaseCodeInput,
    ack: boolean,
  ): Promise<BaseShareResult>;
  deleteSharedCode(ctx: BaseContext, remoteBaseId: number, codeId: number): Promise<ActionResult>;
  /** „Code zeigen“ für einen geteilten Code: fragt jedes Mal den Companion-Server */
  revealSharedCode(ctx: BaseContext, remoteBaseId: number, codeId: number): Promise<BaseCodeSecret>;
  copySharedCode(ctx: BaseContext, remoteBaseId: number, codeId: number): Promise<ActionResult>;
  setBasesShowTeam(on: boolean): Promise<ActionResult>;
  /** „Meine geteilten Basen und Codes am Server löschen“ */
  deleteMySharedBases(): Promise<ActionResult>;
  /** Einrichtungs-Assistent (RCP-0058): gewählter Weg, beendet/übersprungen, ob er sich von selbst zeigt */
  onboarding(): Promise<OnboardingState>;
  /** Weg wählen, beenden oder überspringen; nur im Hauptfenster */
  setOnboarding(patch: OnboardingPatch): Promise<OnboardingState>;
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
  stats: 'rc:stats',
  resetStats: 'rc:stats-reset',
  mapTracks: 'rc:map-tracks',
  setMapPaths: 'rc:map-paths',
  cameras: 'rc:cameras',
  addCamera: 'rc:camera-add',
  renameCamera: 'rc:camera-rename',
  removeCamera: 'rc:camera-remove',
  moveCamera: 'rc:camera-move',
  cameraThumb: 'rc:camera-thumb',
  openCamera: 'rc:camera-open',
  closeCamera: 'rc:camera-close',
  cameraFrame: 'rc:camera-frame',
  cameraInput: 'rc:camera-input',
  autoServer: 'rc:auto-server',
  setAutoServer: 'rc:auto-server-set',
  pickRustDir: 'rc:auto-server-pick',
  fights: 'rc:fights',
  fightHits: 'rc:fight-hits',
  fightTrack: 'rc:fight-track',
  clearFights: 'rc:fights-clear',
  fightAssignInfo: 'rc:fight-assign-info',
  fightAssign: 'rc:fight-assign',
  fightUnassign: 'rc:fight-unassign',
  update: 'rc:update',
  setUpdateCheck: 'rc:update-set',
  dismissUpdate: 'rc:update-dismiss',
  openRelease: 'rc:update-open',
  tracker: 'rc:tracker',
  setTrackerShowTeam: 'rc:tracker-team',
  adoptTrackerList: 'rc:tracker-adopt',
  dismissTrackerAdopt: 'rc:tracker-adopt-dismiss',
  trackerHistory: 'rc:tracker-history',
  companion: 'rc:companion',
  setCompanion: 'rc:companion-set',
  removeCompanion: 'rc:companion-remove',
  checkCompanion: 'rc:companion-check',
  companionLogin: 'rc:companion-login',
  companionCancel: 'rc:companion-cancel',
  companionLogout: 'rc:companion-logout',
  revokeCompanionDevice: 'rc:companion-revoke',
  serverSetup: 'rc:server-setup',
  serverSetupLink: 'rc:server-setup-link',
  serverSetupUnlink: 'rc:server-setup-unlink',
  serverSetupMain: 'rc:server-setup-main',
  serverSetupServer: 'rc:server-setup-server',
  serverSetupPiscord: 'rc:server-setup-piscord',
  serverSetupAuto: 'rc:server-setup-auto',
  setBmToken: 'rc:bm-token-set',
  removeBmToken: 'rc:bm-token-remove',
  openBmTokens: 'rc:bm-token-open',
  searchBmServers: 'rc:bm-search',
  assignBmServer: 'rc:bm-assign',
  trackPlayer: 'rc:tracker-track',
  addTrackedPlayer: 'rc:tracker-add',
  steamKey: 'rc:steam-key',
  setSteamKey: 'rc:steam-key-set',
  removeSteamKey: 'rc:steam-key-remove',
  openSteamKeys: 'rc:steam-key-open',
  pickTrackedPlayer: 'rc:tracker-pick',
  untrackPlayer: 'rc:tracker-untrack',
  removeTrackerGroup: 'rc:tracker-group-remove',
  renameTrackerGroup: 'rc:tracker-group-rename',
  moveTrackedPlayer: 'rc:tracker-move',
  automation: 'rc:automation',
  saveScene: 'rc:scene-save',
  deleteScene: 'rc:scene-delete',
  runScene: 'rc:scene-run',
  saveRule: 'rc:rule-save',
  deleteRule: 'rc:rule-delete',
  setRuleEnabled: 'rc:rule-enable',
  setOilRig: 'rc:oilrig-set',
  setAutomationOptions: 'rc:automation-options',
  resumeRules: 'rc:rules-resume',
  bases: 'rc:bases',
  saveBase: 'rc:base-save',
  deleteBase: 'rc:base-delete',
  saveBaseCode: 'rc:base-code-save',
  deleteBaseCode: 'rc:base-code-delete',
  revealBaseCode: 'rc:base-code-reveal',
  copyBaseCode: 'rc:base-code-copy',
  adoptBases: 'rc:bases-adopt',
  dropPreviousBases: 'rc:bases-drop-previous',
  // RCP-0055
  setBaseVisibility: 'rc:base-visibility',
  setBaseCodeVisibility: 'rc:base-code-visibility',
  saveSharedBase: 'rc:shared-base-save',
  deleteSharedBase: 'rc:shared-base-delete',
  saveSharedCode: 'rc:shared-code-save',
  deleteSharedCode: 'rc:shared-code-delete',
  revealSharedCode: 'rc:shared-code-reveal',
  copySharedCode: 'rc:shared-code-copy',
  setBasesShowTeam: 'rc:bases-show-team',
  deleteMySharedBases: 'rc:bases-delete-shared',
  // RCP-0058
  onboarding: 'rc:onboarding',
  setOnboarding: 'rc:onboarding-set',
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
  /** Gleiche Gegenstände zusammengezählt, größte Menge zuerst; Namen löst `shared/items.ts` aus der ID auf (RCP-0044) */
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
  /**
   * Ein anderer Steam-Account als der gekoppelte hat das Gerät gekoppelt (RCP-0045): die App fragt und schaltet es
   * nicht (`state` ist dann `unknown`), bis es im Spiel neu gekoppelt wird
   */
  foreign?: boolean;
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

export const EVENT_KINDS = ['alarm', 'team', 'device', 'connection', 'timer', 'tracker'] as const;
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
    /** Zeilen des Battlemetrics-Moduls zum Zeitpunkt des Alarms (RCP-0041); leer ohne Modul oder Zuordnung */
    enemies: string[];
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
  /** Benachrichtigung, wenn ein getrackter Spieler online kommt oder offline geht (RCP-0041) */
  tracker: boolean;
}

export const MAP_LAYERS = ['grid', 'monuments', 'team', 'paths', 'deaths', 'markers', 'own', 'shared'] as const;
export type MapLayer = (typeof MAP_LAYERS)[number];
/** Sichtbare Ebenen der Karte */
export type MapLayers = Record<MapLayer, boolean>;
export const LAYER_NAMES: Record<MapLayer, string> = {
  grid: 'Raster',
  monuments: 'Monumente',
  team: 'Team',
  paths: 'Wege',
  deaths: 'Todesorte & Heatmap',
  markers: 'Marker von Rust+',
  own: 'Eigene Marker & Zonen',
  shared: 'Einträge von Teammitgliedern',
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

/** Ein Tod mit Ort in diesem Wipe und im Zeitraum der Ebenen (aus der Session-Statistik) */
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
  /** Eigene Marker und Zonen dieses Servers und Wipes, dazu die Team-Einträge (RCP-0054, negative `id`) */
  items: MapItem[];
  /** Team-Einträge am Companion-Server (RCP-0054); `null`: ohne Anmeldung per Steam (dann gibt es keine) */
  shared: MapSharedState | null;
  /** Ebenen der Karte im Hauptfenster */
  layers: MapLayers;
  /** Einstellungen der Ebene „Wege“ */
  paths: MapPathOptions;
}

/** Stand der Team-Einträge auf der Karte (RCP-0054) */
export interface MapSharedState {
  /** Stand der lokalen Kopie (ms seit Epoche); `null`: noch nie abgerufen */
  at: number | null;
  /** Der letzte Abruf gelang eben: Team-Einträge lassen sich ändern */
  live: boolean;
  /** Warum nicht (z. B. Server nicht erreichbar, keine Team-Meldung); `null`: kein Problem */
  text: string | null;
  /** Eigene Team-Einträge auf dieser Karte und die Grenze des Servers */
  own: number;
  max: number;
}

/** Zeitraum der Ebenen „Wege“ und „Todesorte & Heatmap“ in Stunden; 0: ganzer Wipe */
export const PATH_HOURS = [1, 6, 24, 0] as const;
export type PathHours = (typeof PATH_HOURS)[number];

export interface MapPathOptions {
  hours: PathHours;
  /** SteamIDs der Mitglieder, deren Weg ausgeblendet ist */
  hidden: string[];
}

/** Farben der Teammitglieder (Wege auf der Karte, Legende): feste Reihenfolge, je Mitglied gleichbleibend */
export const MEMBER_COLORS = [
  '#338ced',
  '#e76624',
  '#00a888',
  '#d28e05',
  '#e24d8b',
  '#0aac23',
  '#9887ef',
  '#eb6263',
] as const;

export interface MapTrackMember {
  steamId: string;
  name: string;
  /** Stelle in `MEMBER_COLORS` */
  color: number;
}

export interface MapTrack extends MapTrackMember {
  /** Linienzüge als `[x, y, x, y, …]` in Spielkoordinaten (Meter), für die Anzeige ausgedünnt */
  segments: number[][];
}

/** Tode in einer Rasterzelle (Mittel der Orte) */
export interface MapHeatCell {
  x: number;
  y: number;
  n: number;
}

export interface MapTracks {
  /** Mitglieder mit erfassten Wegpunkten in diesem Wipe (auch ausgeblendete) */
  members: MapTrackMember[];
  /** Wege der nicht ausgeblendeten Mitglieder im gewählten Zeitraum; leer, wenn nicht angefragt */
  tracks: MapTrack[];
  /** Todesorte im gewählten Zeitraum, gerastert; leer, wenn nicht angefragt */
  heat: MapHeatCell[];
}

export const STATS_RANGES = ['wipe', 'today', 'day'] as const;
/** `wipe`: ganzer Wipe; `today`: seit Mitternacht; `day`: letzte 24 h (jeweils auf volle Stunden) */
export type StatsRange = (typeof STATS_RANGES)[number];

export interface StatsQuery {
  /** Wipe aus `StatsState.wipes`; ohne Angabe der laufende bzw. jüngste */
  wipeId?: number | null;
  range?: StatsRange;
}

export interface StatsWipe {
  id: number;
  /** Wipe-Zeitpunkt laut Server (ms seit Epoche); 0, wenn unbekannt */
  wipeAt: number;
  /** Erster und letzter erfasster Team-Stand */
  firstAt: number;
  lastAt: number;
  /** Der jüngste Wipe dieses Servers */
  latest: boolean;
}

export interface StatsMember {
  steamId: string;
  name: string;
  /** Stelle in `MEMBER_COLORS` (wie auf der Karte) */
  color: number;
  /** Der gekoppelte Account */
  self: boolean;
  /** Im letzten Team-Stand online; `null`: gerade nicht erfasst (keine Verbindung, nicht mehr im Team) */
  online: boolean | null;
  /** Zeit, in der die App dieses Mitglied erfasst hat */
  seenMs: number;
  onlineMs: number;
  /** Online, am Leben und länger als 3 min praktisch nicht bewegt */
  afkMs: number;
  meters: number;
  deaths: number;
  /** Laufendes Leben seit dem letzten Spawn; `null`: tot, unbekannt oder gerade nicht erfasst */
  lifeNow: number | null;
  /** Längstes Leben (beendete im Zeitraum und das laufende); `null`: keines bekannt */
  lifeLongest: number | null;
  /** Mittel der im Zeitraum beendeten Leben; `null`: keines bekannt */
  lifeAvg: number | null;
}

export interface StatsDeath {
  id: number;
  at: number;
  name: string;
  grid: string | null;
  lifeMs: number | null;
}

export interface StatsState {
  /** Name des aktiven Servers; `null` ohne aktiven Server */
  server: string | null;
  relayId: string | null;
  connection: { connected: boolean; text: string };
  /** Die App erfasst gerade (frischer Team-Stand des aktiven Servers) */
  recording: boolean;
  /**
   * Der jüngste Wipe ist in diesem Lauf der App durch einen Team-Stand bestätigt. `false`: letzter bekannter Wipe;
   * ob der Server inzwischen gewipt hat, zeigt erst die Verbindung.
   */
  confirmed: boolean;
  /** Wipes dieses Servers mit Daten, der jüngste zuerst */
  wipes: StatsWipe[];
  /** Der gezeigte Wipe; `null`: noch nichts erfasst */
  wipe: StatsWipe | null;
  range: StatsRange;
  /** Beginn des Zeitraums (ms seit Epoche, volle Stunde); `null`: ganzer Wipe */
  from: number | null;
  /** Erfasste Zeit im Zeitraum und dessen Länge (`null`: bei früheren Wipes unbekannt) */
  coverage: { observedMs: number; spanMs: number | null };
  members: StatsMember[];
  /** Jüngste Tode im Zeitraum (höchstens 8) */
  deaths: StatsDeath[];
  /** „Online über die Zeit“: je Tag (ganzer Wipe) oder je Stunde */
  chart: {
    unit: 'day' | 'hour';
    /** Beginn jedes Abschnitts (ms seit Epoche) */
    starts: number[];
    /** Erfasste Zeit der App je Abschnitt (ms) */
    observed: number[];
    series: { steamId: string; online: number[] }[];
  };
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

/** Eine vom Nutzer eingetragene Kamera des aktiven Servers (RCP-0036) */
export interface CameraSummary {
  /** Kennung, wie sie im Spiel an der Kamera vergeben ist */
  id: string;
  /** Eigener Name, sonst die Kennung */
  name: string;
  /** Zeitpunkt des letzten Vorschaubilds (ms seit Epoche); `null`: noch keines */
  thumbAt: number | null;
  /** Diese Kamera wird gerade gezeigt */
  open: boolean;
}

export interface CamerasState {
  /** Name des aktiven Servers; `null` ohne aktiven Server */
  server: string | null;
  relayId: string | null;
  connection: { connected: boolean; text: string };
  cameras: CameraSummary[];
  /** Höchstzahl an Kameras je Server */
  max: number;
  /** Gemerkte Darstellung des Kamerabilds (RCP-0049); ohne gemerkte `klar` */
  view: CameraViewMode;
}

/**
 * Strahlen eines ganzen Kamerabilds (RCP-0049): 3 Bytes je Bildpunkt, Zeile 0 oben (`RayField` in
 * `camera-paint.ts`); daraus zeichnet die Oberfläche das Bild in der gewählten Darstellung.
 */
export interface CameraRays {
  width: number;
  height: number;
  data: Uint8Array;
  /** Zeitpunkt des Bildes (ms seit Epoche) */
  at: number;
  /** Reichweite der Kamera in Metern (`farPlane`); die Entfernung eines Strahls ist ein Anteil davon */
  far: number;
  /** Tageszeit laut Server (0 Nacht, 1 Tag); `null`: nicht gemeldet */
  day: number | null;
}

/** Ein Kamerabild als RGBA-Bytes (Zeile 0 oben); kommt als Bytes über die Brücke, nicht als Text */
export interface CameraImage {
  width: number;
  height: number;
  data: Uint8Array;
  /** Zeitpunkt des Bildes (ms seit Epoche) */
  at: number;
}

/**
 * Stand der Live-Ansicht für das fragende Fenster.
 * `idle`: dieses Fenster zeigt keine Kamera; `connecting`: Abo wird bestellt; `live`: Bilder kommen;
 * `stalled`: abonniert, aber seit einigen Sekunden kein Bild; `error`: der Server hat das Abo abgelehnt (wird alle
 * 10 s erneut versucht); `offline`: keine Verbindung zum Server.
 */
export interface CameraLive {
  id: string | null;
  state: 'idle' | 'connecting' | 'live' | 'stalled' | 'error' | 'offline';
  /** Zustand in Worten, z. B. `live`, `verbindet`, `Kamera nicht gefunden` */
  text: string;
  /** Zeitpunkt des letzten empfangenen Bildteils (ms seit Epoche); `null`: noch keiner */
  lastAt: number | null;
  /** Was sich steuern lässt (aus `controlFlags`): nur die Blickrichtung; Tasten (Zoom, Feuern) meldet die App nie */
  control: { pan: boolean };
  /** Hinweis, warum die Kamera nur gezeigt wird (z. B. Geschütz); sonst `null` */
  note: string | null;
  /** Zahl der Spieler, die der letzte Broadcast im Bild meldet (ohne Namen); `null` ohne Bild */
  players: number | null;
  /** Laufende Nummer des Bildstands */
  seq: number;
  /** Das Bild, wenn es neuer ist als der Stand `since` der Anfrage; sonst `null` */
  image: CameraImage | null;
  /**
   * Nur wenn `cameraFrame` mit einer Darstellung gefragt wurde (RCP-0049): statt `image` die Strahlen des Bildes,
   * wenn es neuer ist als `since`; sonst `null`
   */
  rays?: CameraRays | null;
}

// --- Spieler und Tracker über Battlemetrics (RCP-0041) ---

export interface TrackerOnline {
  /** Battlemetrics-Spieler-ID */
  id: string;
  name: string;
  /** Beginn der Sitzung (ms seit Epoche); ohne `known` nur „mindestens seit“ (erste Sichtung) */
  since: number;
  known: boolean;
  /** Gruppen, in denen der Spieler getrackt ist */
  groups: string[];
}

export interface TrackerMember {
  id: string;
  name: string;
  online: boolean;
  /** Beginn der laufenden Sitzung; `null`: offline */
  since: number | null;
  known: boolean;
  /** Zuletzt online gesehen (ms seit Epoche); `null`: unbekannt */
  lastSeen: number | null;
  /** Beginn der letzten von der App beobachteten Sitzung; `null`: noch keine */
  lastLogin: number | null;
  /** Beobachtete Spielzeit seit Montag 00:00 Ortszeit */
  weekMs: number;
  /** SteamID64, die der Nutzer beim Hinzufügen selbst eingegeben hat (RCP-0046); nicht von Battlemetrics, ungeprüft */
  steamId: string | null;
  /** RCP-0053, nur mit Companion-Server: `self` oder Name des Teammitglieds, dem der Eintrag gehört */
  owner?: string | null;
  /** Alle Besitzer (derselbe Spieler von mehreren getrackt), `self` zuerst */
  owners?: string[];
  /** Herkunft des ältesten Eintrags: App, Token der Kommandozeile, Liste des Bots aus Piscord (vor RCP-0053) */
  origin?: 'app' | 'cli' | 'bot' | null;
}

/** Kandidat einer Suche im Feld „Spieler hinzufügen“ (RCP-0046) */
export interface TrackerCandidate {
  /** Battlemetrics-Spieler-ID */
  id: string;
  name: string;
  /** auf dem zugeordneten Server online; `null`: unbekannt */
  online: boolean | null;
  /** dort zuletzt gesehen (ms seit Epoche); `null`: unbekannt */
  lastSeen: number | null;
  /** Gruppen, in denen der Spieler schon getrackt ist */
  groups: string[];
}

export interface TrackerLookup {
  /** `steam`: Abgleich der SteamID bei Battlemetrics; `steamName`: über den Steam-Profilnamen; `name`: Namenssuche */
  via: 'steam' | 'steamName' | 'name';
  /** Name, nach dem gesucht wurde (leer bei `steam`) */
  name: string;
  /** Erklärung für den Nutzer, auch bei leerer Liste */
  note: string;
  candidates: TrackerCandidate[];
  /** Höchstzahl der Kandidaten; sind es so viele, gibt es womöglich weitere */
  max: number;
}

export type TrackerAddResult =
  | { ok: true; tracked: true; text: string }
  | { ok: true; tracked: false; lookup: TrackerLookup }
  /** `hint` `steamKey` (RCP-0047): ein eigener Steam-API-Schlüssel in den Einstellungen behebt das */
  | { ok: false; text: string; hint?: 'steamKey' };

/** Eigener Steam-Web-API-Schlüssel (RCP-0047): die Oberfläche erfährt nur, ob einer hinterlegt ist, nie den Wert */
export interface SteamKeyState {
  /** `false`: in dieser App gibt es die Steam Web API nicht (Tests ohne Netz) */
  available: boolean;
  key: boolean;
  /** Steam hat den hinterlegten Schlüssel bei der letzten Anfrage abgelehnt */
  rejected: boolean;
}

export interface TrackerGroup {
  /** Gruppenname in Kleinbuchstaben */
  key: string;
  name: string;
  members: TrackerMember[];
}

export interface TrackerState {
  /** Die App hat einen Zugang zur API (immer, außer in Tests ohne Netz) */
  available: boolean;
  /** Ein Token ist hinterlegt (der Token selbst verlässt den Hauptprozess nie) */
  token: boolean;
  relayId: string | null;
  server: string | null;
  /** Zugeordneter Battlemetrics-Server des aktiven Servers */
  mapping: { bmId: string; name: string } | null;
  /** Zeitpunkt des letzten Abrufs; `null`: noch keiner */
  at: number | null;
  /** Der Stand ist älter als 5 Minuten */
  stale: boolean;
  /** Warum es keine oder keine frischen Daten gibt (z. B. „Token abgelehnt“); `null`: alles in Ordnung */
  reason: string | null;
  /** Längste Sitzung zuerst */
  online: TrackerOnline[];
  groups: TrackerGroup[];
  /** Zahl getrackter Spieler und die Obergrenze */
  tracked: number;
  maxTracked: number;
  /**
   * Companion-Server hinterlegt (RCP-0051): Liste, Stand und Verlauf kommen vom Server; `mapping`, `at`, `stale`,
   * `reason` und `groups` sind dann die des Servers, `online` enthält nur getrackte Spieler. Ohne Server fehlt das Feld.
   */
  remote?: TrackerRemoteState;
}

/** Stand des Companion-Servers in der Ansicht „Spieler & Tracker“ (RCP-0051) */
export interface TrackerRemoteState {
  address: string;
  /** Letzte erfolgreiche Antwort mit der Trackerliste (eigene Uhr); `null`: noch keine */
  fetchedAt: number | null;
  /** Stand des Servers (`at` seiner Liste, Uhr des Servers): ändert sich nur mit einem neuen Abruf dort */
  serverAt: number | null;
  /** Warum der letzte Abruf scheiterte (nicht erreichbar, Token abgelehnt …); `null`: in Ordnung */
  problem: string | null;
  /** Der Server hat das Geräte-Token abgelehnt */
  rejected: boolean;
  /** Name des aktiven Rust-Servers am Server; `null`: keiner oder unbekannt */
  server: string | null;
  /** Was dem Server fehlt (aus `/api/v1/info`) */
  missing: CompanionMissing[];
  /** Mehr Einträge, als der Server schickt (über 500) */
  truncated: boolean;
  /**
   * RCP-0053: `steam`: per Steam angemeldet, die Liste gilt für den aktiven Rust-Server der App (eigene Einträge und
   * die der Teammitglieder); `token`: Token von Hand, Sicht des Haupt-Accounts am Server
   */
  via: 'steam' | 'token';
  /**
   * Warum es (noch) keine Liste gibt, obwohl der Server erreichbar ist: keine gültige Team-Meldung für diesen
   * Rust-Server (403 `no_report`) oder kein aktiver Rust-Server in der App. `groups` und `online` sind dann leer.
   */
  waiting: string | null;
  /** Grund aus `waiting` als Kennung: `no_report` oder `no_server`; `null` ohne */
  waitingCode: 'no_report' | 'no_server' | null;
  /** „Einträge von Teammitgliedern zeigen“ (Standard an) */
  showTeam: boolean;
  /** So viele Einträge von Teammitgliedern blendet der Schalter gerade aus */
  hidden: number;
  /** Gruppen umbenennen und entfernen geht am Server */
  groupEdit: boolean;
  /** Volle Online-Liste vom Server (nur per Steam angemeldet); `null`: gibt es nicht */
  players: TrackerRemotePlayers | null;
  /** Der Server fragt den zugeordneten Battlemetrics-Server gerade regelmäßig ab; `null`: unbekannt */
  observed: boolean | null;
  /** „Lokale Liste übernehmen“; `null`: kein Angebot */
  adopt: TrackerAdoptState | null;
}

/** Online-Liste des zugeordneten Battlemetrics-Servers laut Companion-Server (RCP-0053) */
export interface TrackerRemotePlayers {
  /** Stand des Servers (eigene Uhr); `null`: keine Daten */
  at: number | null;
  stale: boolean;
  reason: string | null;
  online: TrackerOnline[];
  total: number;
  truncated: boolean;
  /** Letzte Antwort (eigene Uhr); `null`: noch keine */
  fetchedAt: number | null;
  problem: string | null;
}

/** Angebot und Fortschritt von „Lokale Liste übernehmen“ (RCP-0053) */
export interface TrackerAdoptState {
  /** Einträge der eigenen Liste der App (Spieler je Gruppe) */
  entries: number;
  running: boolean;
  /** So weit ist die laufende Übernahme */
  done: number;
  /** Ergebnis der letzten Übernahme („n übernommen, m schon vorhanden, k fehlgeschlagen“); `null`: noch keine */
  result: string | null;
  /** Rust-Server, für den die Einträge angelegt werden (aktiver Server der App; Nacharbeit RCP-0053); `null`: keiner */
  target: string | null;
}

/** Was dem Companion-Server fehlt: aktiver Rust-Server, Battlemetrics-Token, Zuordnung des BM-Servers */
export type CompanionMissing = 'rustServer' | 'battlemetrics' | 'bmServer';

/**
 * Companion-Server in den Einstellungen (RCP-0051): Adresse und was der Server über sich sagt; das Geräte-Token
 * verlässt den Hauptprozess nie.
 */
export interface CompanionState {
  /** `false`: in dieser App gibt es keinen Zugang (Tests ohne Netz) */
  available: boolean;
  configured: boolean;
  /** Eingetragene Adresse (vereinheitlicht); `null` ohne Server */
  address: string | null;
  /** Name des Geräte-Tokens am Server */
  device: string | null;
  /** Version des Servers */
  version: string | null;
  /** Läuft der Server mit Piscord? */
  piscord: boolean | null;
  /** Aktiver Rust-Server am Server */
  server: string | null;
  bm: { enabled: boolean; server: { id: string; name: string } | null } | null;
  missing: CompanionMissing[];
  /** Letzte erfolgreiche Antwort (eigene Uhr) */
  checkedAt: number | null;
  problem: string | null;
  rejected: boolean;
  /** Anmeldung per Steam (RCP-0052): läuft gerade?, abgelehnt (RCP-0060)? */
  login: CompanionLoginState;
  /** Wie die App am Server angemeldet ist; `null` ohne Server */
  account: CompanionAccountState | null;
}

/** Anmeldung per Steam (RCP-0052); der Prüfwert bleibt im Hauptprozess */
export interface CompanionLoginState {
  /** `window`: Anmelde-Fenster offen; `redeem`: Token wird eingelöst */
  busy: 'window' | 'redeem' | null;
  /**
   * RCP-0060: letzte Anmeldung abgelehnt: `no_access` „Kein Zugang“ (nicht im Team eines Nutzers des Servers),
   * `old_server` (älterer Server verlangt einen Beitrittscode); `null`: keine Ablehnung offen
   */
  refusal: CompanionRefusal | null;
  /** Adresse der abgelehnten Anmeldung (für „Erneut anmelden“) */
  address: string | null;
}

export type CompanionRefusal = 'no_access' | 'old_server';

export type CompanionLoginResult = ActionResult & { refusal?: CompanionRefusal };

/** Ein gekoppelter Rust+-Account am Companion-Server (RCP-0057, „Server einrichten“); ohne Geheimnisse */
export interface ServerSetupAccount {
  id: number;
  steamName: string;
  /** SteamID gekürzt („7656…0001“) */
  steamId: string;
  status: 'active' | 'expired';
  expiresAt: number;
  linkedAt: number;
  /** Haupt-Account für den aktiven Server */
  main: boolean;
  /** `app`: über die App gekoppelt; `piscord`: früher per `!rust link` in Piscord */
  via: 'app' | 'piscord';
  /** Anzahl der Server mit Spieler-Token */
  servers: number;
  /** läuft in höchstens 7 Tagen ab (oder ist abgelaufen): Hinweis „Erneuern“ */
  expiresSoon: boolean;
}

/** Ein Rust-Server am Companion-Server (RCP-0057) */
export interface ServerSetupServer {
  id: number;
  name: string;
  active: boolean;
  /** zuletzt gekoppelt (ms seit Epoche), `null`: unbekannt */
  pairedAt: number | null;
  /** Anzahl der gekoppelten Accounts mit Spieler-Token */
  accounts: number;
}

/** Abschnitt „Server einrichten“ (RCP-0057) */
export interface ServerSetupState {
  /**
   * `off`: kein Companion-Server hinterlegt; `unknown`: noch nicht gefragt; `operator`: darf einrichten;
   * `notOperator`: nur Anzeige „eingerichtet von einem Betreiber“; `unsupported`: der Server kennt die Wege nicht
   */
  role: 'off' | 'unknown' | 'operator' | 'notOperator' | 'unsupported';
  accounts: ServerSetupAccount[];
  servers: ServerSetupServer[];
  /** Verbindung des Companion-Servers zu Rust+ */
  connection: {
    server: string | null;
    connected: boolean;
    since: number | null;
    reason: string | null;
  } | null;
  /** Läuft der Companion-Server mit Piscord? */
  piscord: boolean | null;
  /**
   * RCP-0059: Piscord am Companion-Server; `null`: unbekannt oder der Server kennt den Schalter nicht (ältere Version,
   * dann wie RCP-0057 „Server einrichten“)
   */
  piscordLink: ServerSetupPiscord | null;
  /** RCP-0059: Automatik des aktiven Servers; `null`: unbekannt oder ältere Version */
  autoServer: ServerSetupAuto | null;
  /** letzter erfolgreicher Abruf (eigene Uhr) */
  at: number | null;
  /** `window`: Facepunch-Fenster offen; `link`: der Server koppelt gerade; `piscord`: Bot-Code/Schalter (RCP-0059) */
  busy: 'window' | 'link' | 'piscord' | null;
  problem: string | null;
  /** Gibt es das Facepunch-Fenster in dieser App? (ohne: kein Koppeln) */
  canLink: boolean;
  /**
   * RCP-0060: Angebot „Rust+-Account für Piscord koppeln“: Betreiber, Piscord am Server verfügbar, noch kein gültiger
   * Rust+-Account am Server gekoppelt und ein Fenster vorhanden. Ein Klick öffnet direkt das Facepunch-Fenster.
   */
  offer: boolean;
}

/** Piscord am Companion-Server (RCP-0059); ohne Adresse, Code und Schlüssel */
export interface ServerSetupPiscord {
  /** Piscord-Adresse auf dem Host gesetzt (sonst sind Schalter und Code nicht bedienbar) */
  available: boolean;
  enabled: boolean;
  /** der Bot hat eine Identität (Bot-Code früher eingelöst) */
  identity: boolean;
  status: 'unavailable' | 'off' | 'connecting' | 'connected' | 'reconnecting' | 'needs_code' | 'failed';
  error: 'code_invalid' | 'bot_removed' | 'banned' | 'rejected' | 'protocol' | 'internal' | null;
  since: number | null;
  redeeming: boolean;
}

/** Automatik des aktiven Servers (RCP-0059) */
export interface ServerSetupAuto {
  enabled: boolean;
  /** warum die letzte Meldung des Haupt-Accounts nicht zum Wechsel führte */
  hint: { code: 'unknown_server' | 'not_linked' | 'expired'; server: string; at: number } | null;
  /** letzter automatischer Wechsel */
  last: { at: number; server: string } | null;
}

/** Ergebnis von „Koppeln“; `other`: im Fenster war ein anderer Steam-Account angemeldet (Bestätigung nötig) */
export type ServerSetupResult = ActionResult & { other?: boolean };

export interface CompanionAccountState {
  /** `steam`: per Steam angemeldet (RCP-0052); `token`: Geräte-Token von Hand (RCP-0051, „Erweitert“) */
  via: 'steam' | 'token';
  /** Angemeldete SteamID, gekürzt (z. B. „7656…0001“); `null` bei Token von Hand */
  steamId: string | null;
  /** Steam-Name aus der Rust+-Kopplung der App, nur wenn sie dieselbe SteamID hat */
  name: string | null;
  /** In der App ist ein Rust+-Account gekoppelt */
  linked: boolean;
  /** Angemeldet ist ein anderer Steam-Account als der gekoppelte Rust+-Account: die App meldet kein Team */
  wrongAccount: boolean;
  /** Eigene Geräte am Server (`null`: noch nicht abgefragt) */
  devices: CompanionDeviceState[] | null;
  /**
   * RCP-0053: Gibt der Server die Liste des aktiven Rust-Servers heraus (`false`: 403 `no_report`, Team-Meldung fehlt)?
   * `null`: unbekannt
   */
  trackerAllowed: boolean | null;
  /** „Dein Team am Companion-Server“; `null` bei Token von Hand */
  team: CompanionTeamState | null;
}

export interface CompanionDeviceState {
  id: number;
  name: string;
  createdAt: number;
  lastUsed: number | null;
  current: boolean;
}

export interface CompanionTeamState {
  /** Aktiver Rust-Server der App; `null`: keiner */
  server: string | null;
  /** Zeitpunkt der eigenen Meldung am Server (eigene Uhr); `null`: noch keine */
  reportedAt: number | null;
  /** Die eigene Meldung ist jünger als 30 Tage */
  valid: boolean;
  /** Warum die App gerade nicht meldet (keine Verbindung, anderer Account …); `null`: meldet */
  problem: string | null;
  /** Mitglieder der eigenen Rust+-Teamliste; `uses`: steht mit dir am Server in einer Team-Beziehung */
  members: CompanionTeamMember[];
  /** Team-Beziehung laut Server, aber nicht (mehr) in der eigenen Teamliste (endet mit deren nächster Meldung) */
  others: { name: string; bot: boolean; lastSeen: number | null }[];
  /** Letzter Abruf des Stands am Server (eigene Uhr) */
  fetchedAt: number | null;
}

export interface CompanionTeamMember {
  name: string;
  /** Du selbst */
  self: boolean;
  leader: boolean;
  online: boolean;
  /** Nutzt den Companion-Server (Team-Beziehung besteht) */
  uses: boolean;
  /** Der Rust+-Account des Servers (Bot) */
  bot: boolean;
  lastSeen: number | null;
}

export interface TrackerWeek {
  /** Montag der Woche in Ortszeit, `JJJJ-MM-TT` */
  start: string;
  onlineMs: number;
  /** So lange hat die App den Spieler in dieser Woche beobachtet */
  observedMs: number;
}

/** Verlauf eines getrackten Spielers: nur, was die App selbst beobachtet hat */
export interface TrackerHistory {
  id: string;
  name: string;
  /** Beginn der ältesten aufbewahrten Beobachtung; `null`: noch keine */
  since: number | null;
  /** Summen über die Aufbewahrung */
  observedMs: number;
  onlineMs: number;
  /** Die letzten 8 Wochen, älteste zuerst */
  weeks: TrackerWeek[];
  /** Raster `[Wochentag 0 = Montag][Stunde 0–23]` in Ortszeit über dieselben 8 Wochen: online und beobachtet (ms) */
  online: number[][];
  observed: number[][];
  /** Aufbewahrung in Tagen */
  keepDays: number;
  /** `server`: beobachtet vom Companion-Server rund um die Uhr (RCP-0051); ohne Angabe: von der App */
  source?: 'server';
  /** Der Server hat den Verlauf nicht geliefert (nicht erreichbar …) oder nennt einen Grund ohne Daten */
  problem?: string;
}

export type BmSearchResult =
  | { ok: true; servers: { id: string; name: string; players: number; maxPlayers: number }[] }
  | { ok: false; text: string };
