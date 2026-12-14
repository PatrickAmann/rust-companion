import type { ActivityApi } from './activity.js';
import type { AutomationApi } from './automation.js';
import type { AutoServer } from './autoserver.js';
import type { DesktopFights } from './fights.js';
import type { DesktopBases } from './bases.js';
import type { DesktopSharedBases } from './sharedbases.js';
import { CAMERA_NAME_MAX, isCameraId, type DesktopCameras } from './cameras.js';
import type { DesktopMap } from './map.js';
import type { Minimap } from './minimap.js';
import type { DesktopStats } from './stats.js';
import type { DesktopSteamKey } from './steamkey.js';
import type { DesktopCompanion, TrackerBridge } from './companion.js';
import type { DesktopServerSetup } from './companion-setup.js';
import type { UpdateCheck } from './update.js';
import type { Onboarding } from './onboarding.js';
import type { BaseCodeSecret, BaseResult } from '../shared/bases.js';
import {
  CHANNELS,
  type ActionResult,
  type AppInfo,
  type AppState,
  type DeviceResult,
  type DevicesState,
  type LinkResult,
  type MapContext,
  type Overview,
} from '../shared/api.js';

/** Höchstlänge eines Namens, den die Brücke annimmt (Zeichen vor dem Kürzen; der Kern der App prüft genauer) */
const NAME_INPUT_MAX = 200;
const BAD_INPUT: DeviceResult = { ok: false, text: 'Ungültige Eingabe.' };
/** Relay-ID wie in der Datenbank und Entity-ID als Ziffernfolge */
const isRelayId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const isEntityId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,20}$/.test(v);
const isItemId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
/** Karteneinträge: positive IDs sind eigene, negative Team-Einträge am Companion-Server (RCP-0054) */
const isMapItemId = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v !== 0 && Math.abs(v) <= 2 ** 31;
const isStand = (v: unknown): v is number | null | undefined =>
  v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));
/** Karte, auf die sich eine Änderung bezieht (Relay-ID und Kennung des Wipes) */
const isMapContext = (v: unknown): v is MapContext => {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return isRelayId(c.relayId) && typeof c.wipe === 'string' && c.wipe.length > 0 && c.wipe.length <= 100;
};

/** Der Teil von `ipcMain`, den die Brücke braucht */
export interface IpcLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface BridgeDeps {
  info: () => AppInfo;
  state: () => AppState;
  link: () => Promise<LinkResult>;
  unlink: () => Promise<boolean>;
  useServer: (id: number) => boolean;
  overview: () => Promise<Overview>;
  devices: () => DevicesState;
  switchDevice: (relayId: string, entityId: string, on: boolean) => Promise<DeviceResult>;
  renameDevice: (relayId: string, entityId: string, name: string) => DeviceResult;
  removeDevice: (relayId: string, entityId: string) => DeviceResult;
  activity: ActivityApi;
  map: DesktopMap;
  minimap: Pick<Minimap, 'state' | 'set' | 'reset'>;
  stats: Pick<DesktopStats, 'read' | 'reset' | 'tracks' | 'setPathOptions'>;
  cameras: Pick<
    DesktopCameras,
    'read' | 'add' | 'rename' | 'remove' | 'move' | 'thumb' | 'open' | 'close' | 'frame' | 'input'
  >;
  autoServer: Pick<AutoServer, 'state' | 'set'> & Partial<Pick<AutoServer, 'choose'>>;
  /** Ansicht „Kämpfe“ (RCP-0048); ohne Angabe (ältere Tests) gibt es die Kanäle nicht */
  fights?: Pick<DesktopFights, 'read' | 'hits' | 'trackInput' | 'clear'> &
    Partial<Pick<DesktopFights, 'assignInfo' | 'assign' | 'unassign'>>;
  update: Pick<UpdateCheck, 'state' | 'setEnabled' | 'dismiss'>;
  automation: AutomationApi;
  /** Öffnet die Release-Seite der gemeldeten Version; nimmt bewusst keine Adresse entgegen */
  openRelease: () => boolean;
  /**
   * Spieler und Tracker (RCP-0041); ohne Angabe (ältere Tests) gibt es die Kanäle nicht. `add`/`pick` (RCP-0046):
   * ohne Angabe gibt es die beiden Kanäle nicht. Mit Companion-Server verteilt `trackerBridge` (RCP-0051).
   */
  tracker?: TrackerBridge;
  /** Companion-Server (RCP-0051); ohne Angabe (ältere Tests) gibt es die Kanäle nicht */
  companion?: Pick<DesktopCompanion, 'state' | 'set' | 'remove' | 'check'> &
    Partial<Pick<DesktopCompanion, 'login' | 'joinCode' | 'cancelLogin' | 'logout' | 'revokeDevice'>>;
  /** „Server einrichten“ am Companion-Server (RCP-0057); ohne Angabe (ältere Tests) gibt es die Kanäle nicht */
  serverSetup?: Pick<
    DesktopServerSetup,
    'state' | 'link' | 'unlink' | 'setMain' | 'setServer' | 'setPiscord' | 'setAuto'
  >;
  /** Öffnet die Token-Seite von Battlemetrics; nimmt bewusst keine Adresse entgegen */
  openBmTokens?: () => boolean;
  /** Eigener Steam-Web-API-Schlüssel (RCP-0047); ohne Angabe (ältere Tests) gibt es die Kanäle nicht */
  steamKey?: Pick<DesktopSteamKey, 'state' | 'set' | 'remove'>;
  /** Öffnet die Schlüssel-Seite von Steam; nimmt bewusst keine Adresse entgegen */
  openSteamKeys?: () => boolean;
  /** Basen mit Notizen und Türcodes (RCP-0043); ohne Angabe (ältere Tests) gibt es die Kanäle nicht */
  bases?: Pick<
    DesktopBases,
    | 'state'
    | 'save'
    | 'remove'
    | 'saveCode'
    | 'removeCode'
    | 'reveal'
    | 'copy'
    | 'adopt'
    | 'dropPrevious'
    | 'forgetCodes'
  >;
  /** Geteilte Basen am Companion-Server (RCP-0055); ohne Angabe gibt es die Kanäle nicht und der Stand ist lokal */
  sharedBases?: Omit<DesktopSharedBases, 'markerNames'>;
  /** Einrichtungs-Assistent (RCP-0058); ohne Angabe (ältere Tests) gibt es die Kanäle nicht */
  onboarding?: Pick<Onboarding, 'state' | 'set'>;
  /** Kennung des eigenen Fensters, aus dem der Aufruf kommt (`main`, `minimap`); sonst `undefined` */
  viewer: (event: unknown) => string | undefined;
  /** Nur im Probe-Modus vorhanden: Auslöser für den Rauchtest */
  probe?: (name: string, arg: unknown) => unknown;
  /** Nur Aufrufe aus den eigenen Fenstern (Hauptfenster, Minimap) werden beantwortet */
  trusted: (event: unknown) => boolean;
}

/** Meldet die Anfragen der Oberfläche an. Antworten enthalten keine Geheimnisse. */
export function registerBridge(ipc: IpcLike, deps: BridgeDeps): void {
  const guard =
    <T>(fn: (...args: unknown[]) => T) =>
    (event: unknown, ...args: unknown[]): T => {
      if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
      return fn(...args);
    };
  ipc.handle(CHANNELS.info, guard(deps.info));
  ipc.handle(CHANNELS.state, guard(deps.state));
  ipc.handle(CHANNELS.link, guard(deps.link));
  ipc.handle(CHANNELS.unlink, guard(deps.unlink));
  ipc.handle(CHANNELS.overview, guard(deps.overview));
  ipc.handle(CHANNELS.devices, guard(deps.devices));
  ipc.handle(
    CHANNELS.switchDevice,
    guard((relayId, entityId, on) =>
      isRelayId(relayId) && isEntityId(entityId) && typeof on === 'boolean'
        ? deps.switchDevice(relayId, entityId, on)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.renameDevice,
    guard((relayId, entityId, name) =>
      isRelayId(relayId) && isEntityId(entityId) && typeof name === 'string' && name.length <= NAME_INPUT_MAX
        ? deps.renameDevice(relayId, entityId, name)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.removeDevice,
    guard((relayId, entityId) =>
      isRelayId(relayId) && isEntityId(entityId) ? deps.removeDevice(relayId, entityId) : BAD_INPUT,
    ),
  );
  const act = deps.activity;
  ipc.handle(
    CHANNELS.alarms,
    guard(() => act.state()),
  );
  ipc.handle(
    CHANNELS.events,
    guard((query) => act.events(query)),
  );
  ipc.handle(
    CHANNELS.markAlarmsRead,
    guard(() => act.markRead()),
  );
  ipc.handle(
    CHANNELS.createTimer,
    guard((name, minutes) =>
      typeof name === 'string' && name.length <= NAME_INPUT_MAX && typeof minutes === 'number'
        ? act.createTimer(name, minutes)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.cancelTimer,
    guard((id) => (typeof id === 'number' && Number.isInteger(id) && id > 0 ? act.cancelTimer(id) : BAD_INPUT)),
  );
  ipc.handle(
    CHANNELS.setWipe,
    guard((relayId, at) =>
      isRelayId(relayId) && (at === null || (typeof at === 'number' && Number.isFinite(at)))
        ? act.setWipe(relayId, at)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.settings,
    guard(() => act.settings()),
  );
  // unbekannte Schlüssel und falsche Typen verwirft `setSettings`
  ipc.handle(
    CHANNELS.setSettings,
    guard((patch) => act.setSettings(patch)),
  );
  ipc.handle(
    CHANNELS.testNotification,
    guard(() => act.testNotification()),
  );
  const map = deps.map;
  ipc.handle(
    CHANNELS.map,
    guard(() => map.read()),
  );
  ipc.handle(
    CHANNELS.mapImage,
    guard((id) => (typeof id === 'string' && id.length <= 100 ? map.image(id) : null)),
  );
  ipc.handle(
    CHANNELS.reloadMap,
    guard(() => map.reload()),
  );
  // Inhalt des Eintrags (Typen, Auswahl, Längen, Koordinaten, Größen) prüft `parseItemInput`
  ipc.handle(
    CHANNELS.saveMapItem,
    guard((ctx, id, input, updatedAt) =>
      isMapContext(ctx) &&
      (id === null || isMapItemId(id)) &&
      !!input &&
      typeof input === 'object' &&
      (updatedAt === undefined || updatedAt === null || (typeof updatedAt === 'number' && Number.isFinite(updatedAt)))
        ? map.saveItem({ relayId: ctx.relayId, wipe: ctx.wipe }, id, input, updatedAt ?? null)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.deleteMapItem,
    guard((ctx, id, updatedAt) =>
      isMapContext(ctx) && isMapItemId(id) && isStand(updatedAt)
        ? map.deleteItem({ relayId: ctx.relayId, wipe: ctx.wipe }, id, updatedAt ?? null)
        : BAD_INPUT,
    ),
  );
  // unbekannte Ebenen und falsche Typen verwirft `setLayers`
  ipc.handle(
    CHANNELS.setMapLayers,
    guard((patch) => map.setLayers(patch)),
  );
  const minimap = deps.minimap;
  ipc.handle(
    CHANNELS.minimap,
    guard(() => minimap.state()),
  );
  // unbekannte Felder, falsche Typen und Werte außerhalb der Grenzen verwirft bzw. begrenzt `set`
  ipc.handle(
    CHANNELS.setMinimap,
    guard((patch) => minimap.set(patch)),
  );
  ipc.handle(
    CHANNELS.resetMinimap,
    guard(() => minimap.reset()),
  );
  const stats = deps.stats;
  // unbekannte Wipes und Zeiträume fallen in `read` auf den Standard zurück
  ipc.handle(
    CHANNELS.stats,
    guard((query) => stats.read(query)),
  );
  ipc.handle(
    CHANNELS.resetStats,
    guard((wipeId) => (isItemId(wipeId) ? stats.reset(wipeId) : BAD_INPUT)),
  );
  ipc.handle(
    CHANNELS.mapTracks,
    guard((ctx, want) => {
      if (!isMapContext(ctx)) return { members: [], tracks: [], heat: [] };
      const w = want && typeof want === 'object' ? (want as Record<string, unknown>) : {};
      return stats.tracks({ relayId: ctx.relayId, wipe: ctx.wipe }, { paths: w.paths === true, heat: w.heat === true });
    }),
  );
  // unbekannte Felder und falsche Werte verwirft `setPathOptions`
  ipc.handle(
    CHANNELS.setMapPaths,
    guard((patch) => stats.setPathOptions(patch)),
  );
  const cams = deps.cameras;
  /** Wie `guard`, reicht aber die Kennung des fragenden Fensters mit: Live-Bilder gehen nur an dieses */
  const viewing =
    <T>(fn: (viewer: string, ...args: unknown[]) => T) =>
    (event: unknown, ...args: unknown[]): T => {
      const viewer = deps.trusted(event) ? deps.viewer(event) : undefined;
      if (viewer === undefined) throw new Error('Aufruf nicht erlaubt');
      return fn(viewer, ...args);
    };
  const isName = (v: unknown): v is string => typeof v === 'string' && v.length <= NAME_INPUT_MAX;
  /** Mausbewegung je Aufruf; der Kern der App begrenzt und drosselt zusätzlich */
  const isDelta = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 100;
  ipc.handle(
    CHANNELS.cameras,
    guard(() => cams.read()),
  );
  ipc.handle(
    CHANNELS.addCamera,
    guard((relayId, id, name) =>
      // die Kennung prüft `add` selbst (mit verständlicher Meldung); hier nur Typ und Länge
      isRelayId(relayId) && typeof id === 'string' && id.length <= NAME_INPUT_MAX && isName(name)
        ? cams.add(relayId, id, name.slice(0, CAMERA_NAME_MAX * 2))
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.renameCamera,
    guard((relayId, id, name) =>
      isRelayId(relayId) && isCameraId(id) && isName(name) ? cams.rename(relayId, id, name) : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.removeCamera,
    guard((relayId, id) => (isRelayId(relayId) && isCameraId(id) ? cams.remove(relayId, id) : BAD_INPUT)),
  );
  ipc.handle(
    CHANNELS.moveCamera,
    guard((relayId, id, by) =>
      isRelayId(relayId) && isCameraId(id) && (by === -1 || by === 1) ? cams.move(relayId, id, by) : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.cameraThumb,
    guard((relayId, id) => (isRelayId(relayId) && isCameraId(id) ? cams.thumb(relayId, id) : null)),
  );
  ipc.handle(
    CHANNELS.openCamera,
    viewing((viewer, relayId, id) =>
      isRelayId(relayId) && isCameraId(id) ? cams.open(viewer, relayId, id) : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.closeCamera,
    viewing((viewer) => cams.close(viewer)),
  );
  ipc.handle(
    CHANNELS.cameraFrame,
    viewing((viewer, since, view) => {
      const from = typeof since === 'number' && Number.isFinite(since) && since >= 0 ? since : 0;
      // RCP-0049: mit einer bekannten Darstellung kommen die Strahlen statt des fertigen Bildes
      return view === 'klar' || view === 'original' ? cams.frame(viewer, from, view) : cams.frame(viewer, from);
    }),
  );
  ipc.handle(
    CHANNELS.cameraInput,
    viewing((viewer, dx, dy) => (isDelta(dx) && isDelta(dy) ? cams.input(viewer, dx, dy) : BAD_INPUT)),
  );
  // unbekannte Felder und falsche Typen verwirft `set`; einen eingetragenen Ordner prüft es selbst
  ipc.handle(
    CHANNELS.autoServer,
    guard(() => deps.autoServer.state()),
  );
  ipc.handle(
    CHANNELS.setAutoServer,
    guard((patch) => deps.autoServer.set(patch)),
  );
  // „Ordner wählen …“ (RCP-0048): ohne Argumente, den Pfad liefert der Dialog im Hauptprozess; nur das Hauptfenster
  // (ältere Tests bauen die Brücke ohne das Modul)
  const choose = (deps.autoServer as BridgeDeps['autoServer'] | undefined)?.choose;
  if (choose) {
    ipc.handle(CHANNELS.pickRustDir, (event: unknown) => {
      if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
      if (deps.viewer(event) !== 'main') return { ok: false as const, text: 'Nur im Hauptfenster.' };
      return choose();
    });
  }
  // Kämpfe (RCP-0048): der Stand trägt Namen, aber keine SteamID. Die SteamID eines Gegners geht nur über
  // `fightTrack` hinaus (Klick auf „Tracken“), und nur an das Hauptfenster. Inhalt und Zugehörigkeit prüft `fights.ts`.
  const fights = deps.fights;
  if (fights) {
    // die Minimap braucht nichts davon: auch der Stand (Namen anderer Spieler) geht nur an das Hauptfenster
    ipc.handle(CHANNELS.fights, (event: unknown, query: unknown) => {
      if (!deps.trusted(event) || deps.viewer(event) !== 'main') throw new Error('Aufruf nicht erlaubt');
      return fights.read(query);
    });
    ipc.handle(CHANNELS.fightHits, (event: unknown, id: unknown, period: unknown) => {
      if (!deps.trusted(event) || deps.viewer(event) !== 'main') throw new Error('Aufruf nicht erlaubt');
      return fights.hits(id, period);
    });
    ipc.handle(CHANNELS.fightTrack, (event: unknown, key: unknown) => {
      if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
      if (deps.viewer(event) !== 'main') return { ok: false as const, text: 'Nur im Hauptfenster.' };
      return fights.trackInput(key);
    });
    ipc.handle(CHANNELS.clearFights, (event: unknown) => {
      if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
      if (deps.viewer(event) !== 'main') return { ok: false as const, text: 'Nur im Hauptfenster.' };
      return fights.clear();
    });
    // Zuweisen (RCP-0050): nur das Hauptfenster; Schlüssel, Namen und Verweise prüft `fights.ts`
    const { assignInfo, assign, unassign } = fights;
    if (assignInfo && assign && unassign) {
      ipc.handle(CHANNELS.fightAssignInfo, (event: unknown, key: unknown, period: unknown) => {
        if (!deps.trusted(event) || deps.viewer(event) !== 'main') throw new Error('Aufruf nicht erlaubt');
        return assignInfo(key, period);
      });
      ipc.handle(CHANNELS.fightAssign, (event: unknown, key: unknown, period: unknown, choice: unknown) => {
        if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
        if (deps.viewer(event) !== 'main') return { ok: false as const, text: 'Nur im Hauptfenster.' };
        return assign(key, period, choice);
      });
      ipc.handle(CHANNELS.fightUnassign, (event: unknown, key: unknown, period: unknown) => {
        if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
        if (deps.viewer(event) !== 'main') return { ok: false as const, text: 'Nur im Hauptfenster.' };
        return unassign(key, period);
      });
    }
  }
  ipc.handle(
    CHANNELS.update,
    guard(() => deps.update.state()),
  );
  ipc.handle(
    CHANNELS.setUpdateCheck,
    guard((enabled) => deps.update.setEnabled(enabled)),
  );
  ipc.handle(
    CHANNELS.dismissUpdate,
    guard(() => deps.update.dismiss()),
  );
  // ohne Argumente: was die Oberfläche mitschickt, wird nicht gelesen
  ipc.handle(
    CHANNELS.openRelease,
    guard(() => deps.openRelease()),
  );
  const tracker = deps.tracker;
  if (tracker) {
    /** Battlemetrics-ID (Spieler, Server) als Ziffernfolge */
    const isBmId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);
    /** Gruppenschlüssel aus `TrackerState` (Name in Kleinbuchstaben, höchstens 32 Zeichen) */
    const isGroupKey = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;
    /** Freitext aus einem Formular (ID oder Adresse, Gruppenname, Suchtext); der Kern der App prüft genauer */
    const isText = (v: unknown): v is string => typeof v === 'string' && v.length <= NAME_INPUT_MAX;
    ipc.handle(
      CHANNELS.tracker,
      guard((open, viewing) => tracker.state(open === true, viewing === true)),
    );
    // RCP-0053: Schalter und „Lokale Liste übernehmen“ (nur mit Companion-Server; sonst ablehnende Antwort)
    const { setShowTeam, adopt, dismissAdopt } = tracker;
    if (setShowTeam && adopt && dismissAdopt) {
      ipc.handle(
        CHANNELS.setTrackerShowTeam,
        guard((value) => (typeof value === 'boolean' ? setShowTeam(value) : BAD_INPUT)),
      );
      ipc.handle(
        CHANNELS.adoptTrackerList,
        guard(() => adopt()),
      );
      ipc.handle(
        CHANNELS.dismissTrackerAdopt,
        guard(() => dismissAdopt()),
      );
    }
    ipc.handle(
      CHANNELS.trackerHistory,
      guard((playerId) => (isBmId(playerId) ? tracker.history(playerId) : null)),
    );
    // der Token ist ein Geheimnis: er geht nur hinein, keine Antwort enthält ihn
    ipc.handle(
      CHANNELS.setBmToken,
      guard((token) => (typeof token === 'string' && token.length <= 4100 ? tracker.setToken(token) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.removeBmToken,
      guard(() => tracker.removeToken()),
    );
    // ohne Argumente: was die Oberfläche mitschickt, wird nicht gelesen
    ipc.handle(
      CHANNELS.openBmTokens,
      guard(() => deps.openBmTokens?.() ?? false),
    );
    ipc.handle(
      CHANNELS.searchBmServers,
      guard((query) => (isText(query) ? tracker.search(query) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.assignBmServer,
      guard((ref) => (isText(ref) ? tracker.assign(ref) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.trackPlayer,
      guard((ref, group) => (isText(ref) && isText(group) ? tracker.track(ref, group) : BAD_INPUT)),
    );
    // „Spieler hinzufügen“ (RCP-0046): Freitext hinein (was er ist, erkennt `trackerinput.ts`); ein Kandidat nur als
    // BM-ID, und `tracker.ts` nimmt ihn nur aus der zuletzt gelieferten Liste
    const { add, pick } = tracker;
    if (add && pick) {
      ipc.handle(
        CHANNELS.addTrackedPlayer,
        guard((input, group) => (isText(input) && isText(group) ? add(input, group) : BAD_INPUT)),
      );
      ipc.handle(
        CHANNELS.pickTrackedPlayer,
        guard((playerId, group) => (isBmId(playerId) && isText(group) ? pick(playerId, group) : BAD_INPUT)),
      );
    }
    ipc.handle(
      CHANNELS.untrackPlayer,
      guard((playerId, groupKey) =>
        isBmId(playerId) && (groupKey === null || isGroupKey(groupKey))
          ? tracker.untrack(playerId, groupKey)
          : BAD_INPUT,
      ),
    );
    ipc.handle(
      CHANNELS.removeTrackerGroup,
      guard((groupKey) => (isGroupKey(groupKey) ? tracker.removeGroup(groupKey) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.renameTrackerGroup,
      guard((groupKey, name) =>
        isGroupKey(groupKey) && isText(name) ? tracker.renameGroup(groupKey, name) : BAD_INPUT,
      ),
    );
    ipc.handle(
      CHANNELS.moveTrackedPlayer,
      guard((playerId, groupKey, toGroup) =>
        isBmId(playerId) && isGroupKey(groupKey) && isText(toGroup)
          ? tracker.move(playerId, groupKey, toGroup)
          : BAD_INPUT,
      ),
    );
  }
  const companion = deps.companion;
  if (companion) {
    ipc.handle(
      CHANNELS.companion,
      guard(() => companion.state()),
    );
    // das Geräte-Token ist ein Geheimnis: es geht nur hinein, keine Antwort enthält es
    ipc.handle(
      CHANNELS.setCompanion,
      guard((address, token) =>
        typeof address === 'string' && address.length <= 400 && typeof token === 'string' && token.length <= 500
          ? companion.set(address, token)
          : BAD_INPUT,
      ),
    );
    ipc.handle(
      CHANNELS.removeCompanion,
      guard(() => companion.remove()),
    );
    ipc.handle(
      CHANNELS.checkCompanion,
      guard(() => companion.check()),
    );
    // Anmeldung per Steam (RCP-0052): nur aus dem Hauptfenster; Beitrittscode und Gerätename gehen nur hinein
    const { login, joinCode, cancelLogin, logout, revokeDevice } = companion;
    if (login && joinCode && cancelLogin && logout && revokeDevice) {
      const main =
        <T>(fn: (...args: unknown[]) => T) =>
        (event: unknown, ...args: unknown[]): T => {
          if (!deps.trusted(event) || deps.viewer(event) !== 'main') throw new Error('Aufruf nicht erlaubt');
          return fn(...args);
        };
      const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
      ipc.handle(
        CHANNELS.companionLogin,
        main((address, device, code) =>
          short(address, 400) && short(device, 200) && short(code, 200) ? login(address, device, code) : BAD_INPUT,
        ),
      );
      ipc.handle(
        CHANNELS.companionJoin,
        main((code) => (short(code, 200) ? joinCode(code) : BAD_INPUT)),
      );
      ipc.handle(
        CHANNELS.companionCancel,
        main(() => cancelLogin()),
      );
      ipc.handle(
        CHANNELS.companionLogout,
        main(() => logout()),
      );
      ipc.handle(
        CHANNELS.revokeCompanionDevice,
        main((id) =>
          typeof id === 'number' && Number.isInteger(id) && id > 0 && id < 2 ** 31 ? revokeDevice(id) : BAD_INPUT,
        ),
      );
    }
  }
  // RCP-0057: „Server einrichten“ nur aus dem Hauptfenster; die Antworten tragen keine Geheimnisse (der Rücksprung des
  // Facepunch-Fensters bleibt im Hauptprozess und geht nur an den Companion-Server)
  const setup = deps.serverSetup;
  if (setup) {
    const REFUSED = { ok: false as const, text: 'Nur im Hauptfenster.' };
    const main =
      <T>(fn: (...args: unknown[]) => T) =>
      (event: unknown, ...args: unknown[]): T | typeof REFUSED => {
        if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
        return deps.viewer(event) === 'main' ? fn(...args) : REFUSED;
      };
    const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 2 ** 31;
    ipc.handle(
      CHANNELS.serverSetup,
      main(() => setup.state()),
    );
    ipc.handle(
      CHANNELS.serverSetupLink,
      main((allowOther) => (typeof allowOther === 'boolean' ? setup.link(allowOther) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.serverSetupUnlink,
      main((id) => (isId(id) ? setup.unlink(id) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.serverSetupMain,
      main((id) => (isId(id) ? setup.setMain(id) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.serverSetupServer,
      main((id) => (isId(id) ? setup.setServer(id) : BAD_INPUT)),
    );
    // RCP-0059: der Bot-Code ist ein Geheimnis; er geht nur hinein, keine Antwort enthält ihn
    ipc.handle(
      CHANNELS.serverSetupPiscord,
      main((enabled, code) =>
        typeof enabled === 'boolean' && (code === undefined || (typeof code === 'string' && code.length <= 200))
          ? setup.setPiscord(enabled, code)
          : BAD_INPUT,
      ),
    );
    ipc.handle(
      CHANNELS.serverSetupAuto,
      main((enabled) => (typeof enabled === 'boolean' ? setup.setAuto(enabled) : BAD_INPUT)),
    );
  }
  const steamKey = deps.steamKey;
  if (steamKey) {
    ipc.handle(
      CHANNELS.steamKey,
      guard(() => steamKey.state()),
    );
    // der Schlüssel ist ein Geheimnis: er geht nur hinein, keine Antwort enthält ihn
    ipc.handle(
      CHANNELS.setSteamKey,
      guard((key) => (typeof key === 'string' && key.length <= 100 ? steamKey.set(key) : BAD_INPUT)),
    );
    ipc.handle(
      CHANNELS.removeSteamKey,
      guard(() => steamKey.remove()),
    );
    // ohne Argumente: was die Oberfläche mitschickt, wird nicht gelesen
    ipc.handle(
      CHANNELS.openSteamKeys,
      guard(() => deps.openSteamKeys?.() ?? false),
    );
  }
  // Szenen, Regeln, Hotkeys, Oil-Rig-Timer (RCP-0042): hier Typen der Kennungen, den Inhalt prüft `automation.ts`
  const auto = deps.automation;
  const isInput = (v: unknown): v is object => !!v && typeof v === 'object' && !Array.isArray(v);
  ipc.handle(
    CHANNELS.automation,
    guard(() => auto.state()),
  );
  ipc.handle(
    CHANNELS.saveScene,
    guard((relayId, id, input) =>
      isRelayId(relayId) && (id === null || isItemId(id)) && isInput(input)
        ? auto.saveScene(relayId, id, input)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.deleteScene,
    guard((relayId, id) => (isRelayId(relayId) && isItemId(id) ? auto.deleteScene(relayId, id) : BAD_INPUT)),
  );
  ipc.handle(
    CHANNELS.runScene,
    guard((relayId, id) => (isRelayId(relayId) && isItemId(id) ? auto.runScene(relayId, id) : BAD_INPUT)),
  );
  ipc.handle(
    CHANNELS.saveRule,
    guard((relayId, id, input) =>
      isRelayId(relayId) && (id === null || isItemId(id)) && isInput(input)
        ? auto.saveRule(relayId, id, input)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.deleteRule,
    guard((relayId, id) => (isRelayId(relayId) && isItemId(id) ? auto.deleteRule(relayId, id) : BAD_INPUT)),
  );
  ipc.handle(
    CHANNELS.setRuleEnabled,
    guard((relayId, id, on) =>
      isRelayId(relayId) && isItemId(id) && typeof on === 'boolean' ? auto.setRuleEnabled(relayId, id, on) : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.setOilRig,
    guard((relayId, entityId, kind) =>
      isRelayId(relayId) && isEntityId(entityId) && (kind === null || kind === 'large' || kind === 'small')
        ? auto.setOilRig(relayId, entityId, kind)
        : BAD_INPUT,
    ),
  );
  // unbekannte Felder und Werte außerhalb der Grenzen verwirft `setOptions`
  ipc.handle(
    CHANNELS.setAutomationOptions,
    guard((patch) => auto.setOptions(patch)),
  );
  ipc.handle(
    CHANNELS.resumeRules,
    guard(() => auto.resumeRules()),
  );
  // Basen mit Notizen und Türcodes (RCP-0043): nur für das Hauptfenster. Die Minimap bekommt weder den Stand noch
  // einen Code. Typen der Kennungen hier; Inhalt, Längen und Zugehörigkeit zu Server und Wipe prüft `bases.ts`.
  const bases = deps.bases;
  if (bases) {
    const REFUSED = { ok: false as const, text: 'Nur im Hauptfenster.' };
    const BAD = { ok: false as const, text: 'Ungültige Eingabe.' };
    const mainOnly =
      <T>(fn: (...args: unknown[]) => T, refused: T) =>
      (event: unknown, ...args: unknown[]): T => {
        if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
        return deps.viewer(event) === 'main' ? fn(...args) : refused;
      };
    const isCtx = (v: unknown): v is { relayId: string; wipe: string } => isMapContext(v);
    const shared = deps.sharedBases;
    ipc.handle(
      CHANNELS.bases,
      mainOnly(() => (shared ? shared.state() : bases.state()), {
        server: null,
        relayId: null,
        wipe: null,
        bases: [],
        previous: 0,
        choices: { markers: [], devices: [], cameras: [] },
      }),
    );
    ipc.handle(
      CHANNELS.saveBase,
      mainOnly<BaseResult>(
        (ctx, id, input) =>
          isCtx(ctx) && (id === null || isItemId(id)) && isInput(input)
            ? bases.save({ relayId: ctx.relayId, wipe: ctx.wipe }, id, input)
            : BAD,
        REFUSED,
      ),
    );
    ipc.handle(
      CHANNELS.deleteBase,
      mainOnly<ActionResult>(
        (ctx, id) => (isCtx(ctx) && isItemId(id) ? bases.remove({ relayId: ctx.relayId, wipe: ctx.wipe }, id) : BAD),
        REFUSED,
      ),
    );
    // der Code ist ein Geheimnis: er geht nur hinein, die Antwort enthält ihn nicht
    ipc.handle(
      CHANNELS.saveBaseCode,
      mainOnly<ActionResult>(
        (ctx, baseId, codeId, input) =>
          isCtx(ctx) && isItemId(baseId) && (codeId === null || isItemId(codeId)) && isInput(input)
            ? bases.saveCode({ relayId: ctx.relayId, wipe: ctx.wipe }, baseId, codeId, input)
            : BAD,
        REFUSED,
      ),
    );
    ipc.handle(
      CHANNELS.deleteBaseCode,
      mainOnly<ActionResult>(
        (ctx, baseId, codeId) =>
          isCtx(ctx) && isItemId(baseId) && isItemId(codeId)
            ? bases.removeCode({ relayId: ctx.relayId, wipe: ctx.wipe }, baseId, codeId)
            : BAD,
        REFUSED,
      ),
    );
    // „Code zeigen“: die einzige Antwort mit einem Geheimnis, für genau einen Code
    ipc.handle(
      CHANNELS.revealBaseCode,
      mainOnly<BaseCodeSecret>(
        (ctx, baseId, codeId) =>
          isCtx(ctx) && isItemId(baseId) && isItemId(codeId)
            ? bases.reveal({ relayId: ctx.relayId, wipe: ctx.wipe }, baseId, codeId)
            : BAD,
        REFUSED,
      ),
    );
    ipc.handle(
      CHANNELS.copyBaseCode,
      mainOnly<ActionResult | Promise<ActionResult>>(
        (ctx, baseId, codeId) =>
          isCtx(ctx) && isItemId(baseId) && isItemId(codeId)
            ? bases.copy({ relayId: ctx.relayId, wipe: ctx.wipe }, baseId, codeId)
            : BAD,
        REFUSED,
      ),
    );
    ipc.handle(
      CHANNELS.adoptBases,
      mainOnly<ActionResult>(
        (ctx) => (isCtx(ctx) ? bases.adopt({ relayId: ctx.relayId, wipe: ctx.wipe }) : BAD),
        REFUSED,
      ),
    );
    ipc.handle(
      CHANNELS.dropPreviousBases,
      mainOnly<ActionResult>(
        (ctx) => (isCtx(ctx) ? bases.dropPrevious({ relayId: ctx.relayId, wipe: ctx.wipe }) : BAD),
        REFUSED,
      ),
    );
    // RCP-0055: geteilte Basen und Codes, ebenfalls nur für das Hauptfenster. IDs am Companion-Server sind positiv;
    // Inhalt und Rechte prüfen `sharedbases.ts` und der Server.
    if (shared) {
      const two = (ctx: { relayId: string; wipe: string }) => ({ relayId: ctx.relayId, wipe: ctx.wipe });
      const isVis = (v: unknown): v is 'own' | 'team' => v === 'own' || v === 'team';
      type Answer = ActionResult | Promise<ActionResult>;
      ipc.handle(
        CHANNELS.setBaseVisibility,
        mainOnly<Answer>(
          (ctx, from, id, visibility, marker) =>
            isCtx(ctx) &&
            (from === 'local' || from === 'remote') &&
            isItemId(id) &&
            isVis(visibility) &&
            (marker === undefined || marker === null || marker === 'share' || marker === 'unlink')
              ? shared.setVisibility(two(ctx), from, id, visibility, marker ?? undefined)
              : BAD,
          REFUSED,
        ),
      );
      ipc.handle(
        CHANNELS.setBaseCodeVisibility,
        mainOnly<Answer>(
          (ctx, baseId, codeId, visibility, ack) =>
            isCtx(ctx) && isItemId(baseId) && isItemId(codeId) && isVis(visibility) && typeof ack === 'boolean'
              ? shared.setCodeVisibility(two(ctx), baseId, codeId, visibility, ack)
              : BAD,
          REFUSED,
        ),
      );
      ipc.handle(
        CHANNELS.saveSharedBase,
        mainOnly<Answer>(
          (ctx, id, input) => (isCtx(ctx) && isItemId(id) && isInput(input) ? shared.save(two(ctx), id, input) : BAD),
          REFUSED,
        ),
      );
      ipc.handle(
        CHANNELS.deleteSharedBase,
        mainOnly<Answer>((ctx, id) => (isCtx(ctx) && isItemId(id) ? shared.remove(two(ctx), id) : BAD), REFUSED),
      );
      // der Code ist ein Geheimnis: er geht nur hinein, die Antwort enthält ihn nicht
      ipc.handle(
        CHANNELS.saveSharedCode,
        mainOnly<Answer>(
          (ctx, baseId, codeId, input, ack) =>
            isCtx(ctx) &&
            isItemId(baseId) &&
            (codeId === null || isItemId(codeId)) &&
            isInput(input) &&
            typeof ack === 'boolean'
              ? shared.saveCode(two(ctx), baseId, codeId, input, ack)
              : BAD,
          REFUSED,
        ),
      );
      ipc.handle(
        CHANNELS.deleteSharedCode,
        mainOnly<Answer>(
          (ctx, baseId, codeId) =>
            isCtx(ctx) && isItemId(baseId) && isItemId(codeId) ? shared.removeCode(two(ctx), baseId, codeId) : BAD,
          REFUSED,
        ),
      );
      // „Code zeigen“ für einen geteilten Code: der Wert kommt eben vom Server und wird nirgends gemerkt
      ipc.handle(
        CHANNELS.revealSharedCode,
        mainOnly<BaseCodeSecret | Promise<BaseCodeSecret>>(
          (ctx, baseId, codeId) =>
            isCtx(ctx) && isItemId(baseId) && isItemId(codeId) ? shared.reveal(two(ctx), baseId, codeId) : BAD,
          REFUSED,
        ),
      );
      ipc.handle(
        CHANNELS.copySharedCode,
        mainOnly<Answer>(
          (ctx, baseId, codeId) =>
            isCtx(ctx) && isItemId(baseId) && isItemId(codeId) ? shared.copy(two(ctx), baseId, codeId) : BAD,
          REFUSED,
        ),
      );
      ipc.handle(
        CHANNELS.setBasesShowTeam,
        mainOnly<Answer>((on) => (typeof on === 'boolean' ? shared.setShowTeam(on) : BAD), REFUSED),
      );
      ipc.handle(
        CHANNELS.deleteMySharedBases,
        mainOnly<Answer>(() => shared.deleteMine(), REFUSED),
      );
    }
  }
  // RCP-0058: Zustand des Assistenten nur für das Hauptfenster (die Minimap zeigt ihn nie); ohne Geheimnisse, und
  // `set` übernimmt nur einen bekannten Weg und „beendet“/„übersprungen“
  const onboarding = deps.onboarding;
  if (onboarding) {
    const mainWindow =
      <T>(fn: (...args: unknown[]) => T) =>
      (event: unknown, ...args: unknown[]): T => {
        if (!deps.trusted(event) || deps.viewer(event) !== 'main') throw new Error('Aufruf nicht erlaubt');
        return fn(...args);
      };
    ipc.handle(
      CHANNELS.onboarding,
      mainWindow(() => onboarding.state()),
    );
    ipc.handle(
      CHANNELS.setOnboarding,
      mainWindow((patch) => onboarding.set(patch)),
    );
  }
  const probe = deps.probe;
  if (probe) {
    ipc.handle(
      CHANNELS.probe,
      guard((name, arg) => (typeof name === 'string' && name.length <= 40 ? probe(name, arg) : null)),
    );
  }
  ipc.handle(
    CHANNELS.useServer,
    guard((id) => (typeof id === 'number' && Number.isInteger(id) ? deps.useServer(id) : false)),
  );
}
