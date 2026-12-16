// Kopplung und Server der Desktop-App auf den Bausteinen des Kerns (Ports, `createServerLink`, Tabellen).
// Eigene, kleinere Fassung der Kontologik aus `createApp`: ein lokaler Besitzer, kein Chat.
import { and, eq, or } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { accounts, serverPlayers } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { createLinkLock, lockText, waitText, type LinkLockState } from '@rust-companion/core/rustplus/linklock.js';
import {
  printable,
  RustPlusError,
  sameDevice,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '@rust-companion/core/rustplus/ports.js';
import { createServerLink } from '@rust-companion/core/servers.js';
import type { AccountSummary, AppState, DeviceResult, DevicesState, LinkResult, Overview } from '../shared/api.js';
import { createActivity, type Activity, type ActivityApi } from './activity.js';
import { createAutomation, type Automation, type AutomationApi } from './automation.js';
import { createAutoServer, type AutoServer } from './autoserver.js';
import { createFights, type DesktopFights } from './fights.js';
import { createBases, type ClipboardPort, type DesktopBases } from './bases.js';
import type { CompanionApi } from './companion-api.js';
import { createCompanionSetup, type DesktopServerSetup } from './companion-setup.js';
import { createCompanion, type CompanionLoginPorts, type DesktopCompanion } from './companion.js';
import { createCameras, type CameraRecord, type DesktopCameras, type ThumbCache } from './cameras.js';
import { createDeviceOwners } from './deviceowners.js';
import { createDevices, type DesktopDevices } from './devices.js';
import type { HotkeyPort } from './hotkeys.js';
import { linkState } from './link.js';
import { createMap, wipeKey, type DesktopMap, type MapCache } from './map.js';
import { createMapItems } from './mapitems.js';
import { createSharedBases, type DesktopSharedBases } from './sharedbases.js';
import { createSharedMap } from './sharedmap.js';
import type { Notifier } from './notify.js';
import { createOverview, parseTeam } from './overview.js';
import type { ClientEnv, ClientFiles } from './rustclient.js';
import { createStore } from './settings.js';
import { listServers } from './servers.js';
import { createStats, type DesktopStats } from './stats.js';
import { createThrottle } from './throttle.js';
import { createUpdateCheck, type InstallerLike, type ReleaseSource, type UpdateCheck } from './update.js';

/** Besitzer aller Kopplungen der App (Spalte `accounts.fingerprint`; im Bot steht dort das Piscord-Mitglied) */
export const LOCAL_OWNER = 'desktop';
/** RCP-0069: Sperre der Kopplung nach einer Ablehnung durch Facepunch (`rust_state`) */
export const LINK_LOCK_KEY = 'desktopLinkLock';
const PUSH_ID_LIMIT = 200;
export const REMINDER_MS = 3 * 24 * 3_600_000;

type Account = typeof accounts.$inferSelect;

export interface DesktopCore {
  /**
   * Startet Push-Empfang und Verbindung für eine bestehende Kopplung, Timer und Regeln. Scheitert ein Schritt,
   * laufen die übrigen trotzdem an; danach wirft es einen Fehler, der die gescheiterten Schritte nennt.
   */
  start(): void;
  stop(): Promise<void>;
  state(): AppState;
  /** Koppelt mit dem Rücksprung des Logins (Adresse mit Code oder Code); `null`: abgebrochen */
  link(input: () => Promise<string | null>): Promise<LinkResult>;
  unlink(): Promise<boolean>;
  useServer(id: number): boolean;
  /** Live-Daten des aktiven Servers (siehe `overview.ts`) */
  overview(): Promise<Overview>;
  /** Geräte des aktiven Servers mit Zustand (siehe `devices.ts`) */
  devices(): DevicesState;
  switchDevice(relayId: string, entityId: string, on: boolean): Promise<DeviceResult>;
  renameDevice(relayId: string, entityId: string, name: string): DeviceResult;
  removeDevice(relayId: string, entityId: string): DeviceResult;
  /** Alarme, Ereignisse, Timer, Benachrichtigungen (siehe `activity.ts`) */
  activity: ActivityApi;
  /** Karte des aktiven Servers mit eigenen Markern und Zonen (siehe `map.ts`) */
  map: DesktopMap;
  /** Session-Statistik, Wege und Todesorte (siehe `stats.ts`) */
  stats: DesktopStats;
  /** Kameras des aktiven Servers: Liste, Live-Bild, Schwenken (siehe `cameras.ts`) */
  cameras: DesktopCameras;
  /** Aktiven Server automatisch erkennen (siehe `autoserver.ts`); `tick()` ruft der Hauptprozess alle 10 s */
  autoServer: AutoServer;
  /** Ansicht „Kämpfe“ aus dem Log des Rust-Clients (siehe `fights.ts`); bekommt seine Zeilen vom Leser der Erkennung */
  fights: DesktopFights;
  /** Hinweis auf eine neue Version (siehe `update.ts`) */
  update: UpdateCheck;
  /**
   * Companion-Server (RCP-0051, siehe `companion.ts`) samt „Spieler & Tracker“ (RCP-0061: nur noch die Liste des
   * Servers); `tick()` läuft über `watch()`
   */
  companion: DesktopCompanion;
  /** „Server einrichten“ am Companion-Server (RCP-0057, siehe `companion-setup.ts`) */
  serverSetup: DesktopServerSetup;
  /** Szenen, Regeln, Zeitpläne, Hotkeys, Oil-Rig-Timer (siehe `automation.ts`) */
  automation: AutomationApi;
  /** Basen mit Notizen und Türcodes (siehe `bases.ts`); `tick()` läuft über `watch()` */
  bases: DesktopBases;
  /** Geteilte Basen und Türcodes am Companion-Server (siehe `sharedbases.ts`, RCP-0055) */
  sharedBases: DesktopSharedBases;
  /** Speist gestellte Team-Stände in die Statistik des aktiven Servers ein (Probe-Modus); `false` ohne bekannten Wipe */
  feedStats(samples: { at: number; team: unknown }[]): boolean;
  /** Legt einen Timer beliebiger Dauer für den aktiven Server an (Probe-Modus) */
  startTimer(name: string, ms: number): DeviceResult;
  /** Prüft den Ablauf der Kopplung; der Hauptprozess ruft es regelmäßig auf */
  tick(): void;
  /**
   * Beobachtet den aktiven Server im Hintergrund (Team, Geräte, Verbindung), damit dem Protokoll nichts entgeht;
   * der Hauptprozess ruft es alle 5 s auf. Die Module fragen dabei nicht häufiger als ihre eigenen Takte
   * (Team 15 s, Zeit 30 s, Info und je Gerät 60 s). Diese Takte begrenzen nur jede Art für sich; die Summe aller
   * Anfragen hält die gemeinsame Drossel (`throttle.ts`) unter dem Kontingent von Rust+.
   */
  watch(): void;
}

export function createDesktopCore(opts: {
  db: Db;
  auth: RustPlusAuth;
  push: RustPlusPush;
  relay: RustPlusRelay;
  log: Log;
  now?: () => number;
  /** Der Zustand hat sich geändert (Oberfläche neu laden) */
  onChange: () => void;
  /** Benachrichtigungen des Betriebssystems; ohne Angabe werden keine gezeigt */
  notifier?: Notifier;
  /** Sprachausgabe (die Oberfläche spricht) */
  speak?: (text: string) => void;
  /** Zwischenspeicher der Kartenbilder im Datenordner; ohne Angabe nur im Speicher */
  mapCache?: MapCache;
  /** Vorschaubilder der Kameras im Datenordner; ohne Angabe nur im Speicher */
  cameraThumbs?: ThumbCache;
  /** Aufzeichnung echter Kamera-Broadcasts (nur Entwicklung) */
  cameraRecord?: (entry: CameraRecord) => void;
  /** Dateien des Rust-Clients (nur lesen) samt Umgebung; ohne Angabe gibt es keine automatische Erkennung */
  client?: {
    files: ClientFiles;
    env: ClientEnv;
    /** Ordnerauswahl des Systems (RCP-0048); `undefined`: abgebrochen. Ohne Angabe gibt es den Knopf nicht */
    pickFolder?: (start: string | undefined) => Promise<string | undefined>;
  };
  /** Version der App und Quelle des neuesten Release; ohne Quelle fragt die App nie */
  /** RCP-0038, RCP-0062: `installer` ist der Auto-Updater (ohne Angabe nur der Hinweis) */
  updates?: { version: string; source: ReleaseSource | undefined; installer?: InstallerLike };
  /** Companion-Server unter der Adresse des Nutzers (RCP-0051); ohne Angabe gibt es ihn nicht (kein Netz in Tests) */
  companionApi?: (address: string, token: string) => CompanionApi;
  /** Anmeldung per Steam am Companion-Server und Team-Meldung (RCP-0052); ohne Angabe gibt es sie nicht */
  companionLogin?: CompanionLoginPorts;
  /**
   * Facepunch-Anmeldefenster für „Server einrichten“ (RCP-0057; dasselbe Fenster wie bei der eigenen Kopplung, eine
   * eigene Anmeldung für den Companion-Server); liefert den Rücksprung mit Code oder `null`. Ohne Angabe kein Koppeln.
   */
  companionSetupWindow?: () => Promise<string | null>;
  /**
   * RCP-0060: leert die geteilte Sitzung der Anmeldefenster (nur im Speicher); aufgerufen bei „Kopplung entfernen“ und
   * beim Abmelden vom bzw. Entfernen des Companion-Servers. Ohne Angabe (Tests ohne Electron) nichts.
   */
  clearLoginSession?: () => void;
  /** Globale Hotkeys (RCP-0042); ohne Angabe gibt es keine */
  hotkeys?: HotkeyPort;
  /** Zwischenablage für Türcodes (RCP-0043); ohne Angabe lässt sich nichts kopieren */
  clipboard?: ClipboardPort;
  /** Wecker der Drossel und Pause der Geräterunde (Tests ersetzen sie; sonst echte Zeitgeber) */
  later?: (fn: () => void, ms: number) => () => void;
  sleep?: (ms: number) => Promise<void>;
}): DesktopCore {
  const { db, auth, push, relay, log, onChange } = opts;
  const now = opts.now ?? Date.now;
  let linking = false;
  let stopped = false;
  // RCP-0069: nach HTTP 423/429 von Facepunch eine Zeit lang kein Kopplungsversuch (übersteht den Neustart)
  const lockStore = createStore(db);
  const linkLock = createLinkLock({
    now,
    load: () => lockStore.read<LinkLockState | null>(LINK_LOCK_KEY, null),
    save: (state) => lockStore.write(LINK_LOCK_KEY, state),
  });
  /** Antwort während der Sperre; `null`: keine Sperre */
  const lockedResult = (): LinkResult | null => {
    const until = linkLock.until();
    return until === null ? null : { ok: false, reason: 'locked', text: lockText(until - now()) };
  };
  /** Sperrt nach einer Ablehnung durch Facepunch und sagt es im Log (nur Wartezeit, nie Antworttext) */
  const lockAfter = (e: unknown): LinkResult | null => {
    const until = linkLock.rejected(e);
    if (until === null) return null;
    log(
      'rustplus',
      `Facepunch nimmt keine Registrierung an: nächster Kopplungsversuch frühestens ${waitText(until - now())}`,
    );
    return lockedResult();
  };
  let listener: { stopped: boolean; handle?: { stop(): Promise<void> } } | undefined;

  const account = () => db.select().from(accounts).where(eq(accounts.fingerprint, LOCAL_OWNER)).get();
  const failed = (what: string) => (e: unknown) => log('app', `${what} fehlgeschlagen: ${String(e)}`);

  /** Ein Modul darf die anderen nicht aushebeln: Fehler stehen im Log, der Rest läuft weiter */
  const guard = (what: string, run: () => void): void => {
    try {
      run();
    } catch (e) {
      failed(what)(e);
    }
  };

  const direct = createServerLink({
    db,
    auth,
    relay,
    now,
    log,
    memberName: () => account()?.steamName,
    formatDuration: (ms) => `${Math.max(0, Math.floor(ms / 60_000))} min`,
    onConnected: () => {
      confirmed = direct.connectionId();
      // die Anfrage `getInfo` des Kerns zählt mit; Wartende der vorigen Verbindung enden
      throttle.connected();
      // Regeln und Szenen: ab jetzt gelten Gerätestände als „aus dieser Verbindung“ (vor der ersten Antwort)
      guard('Regeln (Verbindung)', () => automation.connected());
      guard('Geräte (Verbindung)', () => devices.connected());
      guard('Protokoll (Verbindung)', () => activity.connected());
      guard('Kameras (Verbindung)', () => cameras.connected());
      onChange();
    },
    onBroadcast: (b) => {
      // Kamerabilder (samt Bäumen und Objekten im Bild) kommen mehrmals je Sekunde und gehen nur an die Kameras
      if ('cameraRays' in b || 'cameraTrees' in b || 'cameraView' in b) return cameras.broadcast(b);
      devices.broadcast(b);
      overview.broadcast(b);
      activity.broadcast(b);
    },
  });
  // Alle Anfragen der App an Rust+ gehen durch die Drossel: die Module bekommen nur diesen `ServerLink`
  const throttle = createThrottle({ servers: direct, now, log, later: opts.later });
  const servers = throttle.link;

  /** Verbindung, für die `onConnected` kam (der Spielserver hat auf `getInfo` geantwortet) */
  let confirmed: number | undefined;
  const link = linkState(servers, () => confirmed);
  // erst nach `servers` (brauchen die Verbindung); dessen Rückrufe kommen frühestens nach dem Verbinden
  const overview = createOverview({
    db,
    servers,
    now,
    log,
    link,
    onTeam: (relayId, connectionId, team) => {
      // Steht statt des Namens noch die SteamID da (Namensabfrage bei Steam gescheitert): Name aus dem Team-Stand
      try {
        const own = account();
        if (own && own.steamName === own.steamId) {
          const name = team.find((m) => m.steamId === own.steamId)?.name.trim();
          if (name && name !== own.steamId) {
            db.update(accounts)
              .set({ steamName: name.slice(0, 64) })
              .where(eq(accounts.fingerprint, LOCAL_OWNER))
              .run();
            log('rustplus', 'Steam-Name aus dem Team-Stand übernommen');
          }
        }
      } catch (e) {
        log('app', `Steam-Name übernehmen fehlgeschlagen: ${String(e)}`);
      }
      // getrennt: scheitert das Protokoll, erfasst die Statistik den Stand trotzdem (und umgekehrt)
      try {
        activity.team(relayId, connectionId, team);
      } catch (e) {
        log('app', `Team-Ereignisse fehlgeschlagen: ${String(e)}`);
      }
      stats.team(relayId, team);
      // Team-Meldung an den Companion-Server (RCP-0052): nur SteamIDs und Namen, nur per Steam angemeldet
      try {
        companion.team(relayId, connectionId, team);
      } catch (e) {
        log('app', `Companion-Server (Team) fehlgeschlagen: ${String(e)}`);
      }
      try {
        automation.team(relayId, team);
      } catch (e) {
        log('app', `Regeln (Team) fehlgeschlagen: ${String(e)}`);
      }
    },
    onGameTime: (s) => automation.gameTime(s),
  });
  const wipeOf = (relayId: string) => {
    const info = overview.currentInfo(relayId);
    if (!info || info.mapSize <= 0) return undefined;
    return {
      key: wipeKey(info),
      wipeAt: info.wipeAt,
      mapSize: info.mapSize,
      // nur für den Verfall der Türcodes (`bases.ts`): Statistik und Karte nehmen die Kennung wie bisher
      complete: info.seed > 0 && info.wipeAt > 0,
      askedAt: overview.currentInfoAskedAt(relayId) ?? now(),
    };
  };
  const stats: DesktopStats = createStats({
    db,
    servers,
    now,
    log,
    link,
    wipe: wipeOf,
    self: () => account()?.steamId,
    store: createStore(db),
    onChange,
  });
  // Geräte, die ein anderer Account gekoppelt hat, fragt die App nicht mit dem Spieler-Token des jetzigen ab
  const owners = createDeviceOwners({ db, store: createStore(db) });
  /** Geräte-Pairings aus Push oder Verlauf: nur vollständige Angaben */
  const pairedDevice = (body: Record<string, unknown>) => {
    const entityId = String(body.entityId ?? '');
    return body.type === 'entity' && typeof body.id === 'string' && /^\d+$/.test(entityId)
      ? [{ relayId: body.id, entityId }]
      : [];
  };
  const devices: DesktopDevices = createDevices({
    db,
    servers,
    now,
    log,
    onChange,
    link,
    sleep: opts.sleep,
    foreign: (relayId, entityId) => owners.foreign(relayId, entityId, account()?.steamId),
    onSignal: (s) => {
      activity.device(s);
      // Regeln reagieren nur auf Alarme, nie auf Schalterwechsel (keine Schleifen)
      if (s.type === 'alarm') automation.alarm(s.relayId, s.entityId);
    },
  });
  const activity: Activity = createActivity({
    db,
    servers,
    now,
    log,
    onChange,
    notifier: opts.notifier ?? { show: () => {} },
    speak: opts.speak ?? (() => {}),
    time: () => overview.time(),
    lastTeam: (relayId, maxAge) => overview.team(relayId, maxAge),
    quietAlarm: (relayId, entityId) => automation.isOilRig(relayId, entityId),
    // Gegner-Zeilen aus der Liste des Companion-Servers (RCP-0061: die einzige); ohne Anmeldung keine
    enemies: (relayId, at) => companion.alarmLines(relayId, at),
    link,
  });
  // Companion-Server (RCP-0051): seine Trackerliste ist seit RCP-0061 die einzige der App
  const companion: DesktopCompanion = createCompanion({
    // Nacharbeit RCP-0055: abgemeldet oder Server entfernt: die lokale Kopie der Team-Einträge sofort verwerfen;
    // RCP-0060: und die geteilte Sitzung der Anmeldefenster leeren (Steam ist dann wieder abgemeldet)
    onForget: () => {
      sharedMap.forget();
      opts.clearLoginSession?.();
    },
    db,
    store: createStore(db),
    now,
    log,
    api: opts.companionApi,
    active: () => servers.active(),
    onEvent: (e) => activity.tracker(e),
    onChange,
    login: opts.companionLogin,
    self: () => {
      const row = account();
      return row ? { steamId: row.steamId, steamName: row.steamName } : undefined;
    },
    connected: () => link.connected(),
    // Team-Stände gelten für die Meldung nur aus der bestätigten Verbindung (nie aus einer früheren)
    connection: () => (link.connected() ? confirmed : undefined),
  });
  // RCP-0057: Einrichtung des Companion-Servers durch Betreiber; der Rücksprung des Fensters geht nur an den Server
  const serverSetup = createCompanionSetup({
    access: () => companion.setupAccess(),
    configured: () => companion.configured(),
    window: opts.companionSetupWindow,
    now,
    log,
    onChange,
  });

  const cameras: DesktopCameras = createCameras({
    store: createStore(db),
    servers,
    link,
    now,
    log,
    onChange,
    thumbs: opts.cameraThumbs,
    record: opts.cameraRecord,
  });

  // Team-Einträge der Karte am Companion-Server (RCP-0054): nur per Steam angemeldet
  const sharedMap = createSharedMap({
    store: createStore(db),
    now,
    log,
    access: () => companion.mapAccess(),
    noReport: (relay) => companion.mapNoReport(relay),
    blocker: () => companion.reportBlocker(),
    // Nacharbeit RCP-0055: als Meldung des Wipes nur die bestätigte Kennung der bestehenden Verbindung
    confirmed: (relay, wipe) => bases.liveWipe(relay) === wipe,
    onChange,
  });
  const map = createMap({
    db,
    servers,
    now,
    log,
    link,
    overview: () => overview.read(),
    infoCurrent: () => overview.infoCurrent(),
    self: () => account()?.steamId,
    store: createStore(db),
    cache: opts.mapCache,
    onChange,
    stats,
    // Kennzeichen auf der Karte: lokale Basen und geteilte (RCP-0055) an Team-Markern
    bases: (relayId, wipe) => new Map([...sharedBases.markerNames(relayId, wipe), ...bases.markerNames(relayId, wipe)]),
    shared: sharedMap,
    relinkBase: (relayId, wipe, from, to) => bases.relinkMarker(relayId, wipe, from, to),
  });
  // Basen mit Notizen und Türcodes (RCP-0043): ohne Zugang zu Benachrichtigungen und Protokoll
  const bases: DesktopBases = createBases({
    db,
    store: createStore(db),
    now,
    log,
    active: () => servers.active(),
    wipe: wipeOf,
    connected: () => link.connected(),
    cameras: (relayId) => {
      const state = cameras.read();
      return state.relayId === relayId ? state.cameras.map((c) => ({ id: c.id, name: c.name })) : [];
    },
    clipboard: opts.clipboard,
    // Team-Marker (RCP-0054) aus der lokalen Kopie: eine Basis kann auf einen geteilten Marker zeigen
    sharedMarkers: (relayId, wipe, mapSize) =>
      sharedMap
        .read(relayId, wipe, mapSize)
        ?.items.filter((i) => i.kind === 'marker')
        .map((i) => ({ id: i.id, name: i.name, grid: i.grid, x: i.x, y: i.y })) ?? [],
    onChange,
  });

  // Geteilte Basen und Türcodes (RCP-0055): nur per Steam angemeldet; geteilte Codes nie lokal
  const sharedBases: DesktopSharedBases = createSharedBases({
    store: createStore(db),
    now,
    log,
    local: bases,
    access: () => companion.mapAccess(),
    noReport: (relay) => companion.mapNoReport(relay),
    blocker: () => companion.reportBlocker(),
    // eine geteilte Basis zeigt nur auf geteilte Marker: auf Wunsch teilt die App den privaten Marker mit (RCP-0054)
    shareMarker: async (ctx, markerId) => {
      await map.read().catch(() => undefined);
      const w = wipeOf(ctx.relayId);
      if (!w || w.key !== ctx.wipe) return { ok: false, text: 'Die Karte dieses Wipes ist nicht geladen.' };
      const item = mapItems
        .list({ relayId: ctx.relayId, wipe: ctx.wipe, mapSize: w.mapSize })
        .find((i) => i.id === markerId);
      if (!item) return { ok: false, text: 'Den Marker gibt es nicht mehr.' };
      const r = await map.saveItem(
        ctx,
        markerId,
        {
          kind: item.kind,
          name: item.name,
          note: item.note,
          color: item.color,
          icon: item.icon,
          x: item.x,
          y: item.y,
          x2: item.x2,
          y2: item.y2,
          radius: item.radius,
          visibility: 'team',
        },
        item.updatedAt,
      );
      return r.ok ? { ok: true, id: r.item.id } : { ok: false, text: r.text };
    },
    onChange,
  });

  const mapItems = createMapItems({ db, now });
  const automation: Automation = createAutomation({
    store: createStore(db),
    now,
    log,
    onChange,
    active: () => servers.active(),
    link,
    connectionId: () => servers.connectionId(),
    devices: () => devices.read().devices,
    setSwitch: (relayId, entityId, on) => devices.setSwitch(relayId, entityId, on),
    // Bezugspunkte der Regeln „Spielernähe“: eigene Marker (keine Zonen) der Karte des laufenden Wipes
    markers: (relayId) => {
      const wipe = wipeOf(relayId);
      return (
        wipe &&
        mapItems
          .list({ relayId, wipe: wipe.key, mapSize: wipe.mapSize })
          .filter((i) => i.kind === 'marker')
          .map((i) => ({ id: i.id, name: i.name, grid: i.grid, x: i.x, y: i.y }))
      );
    },
    record: (e) => activity.note(e),
    notify: (n) => (opts.notifier ?? { show: () => {} }).show(n),
    silent: () => activity.api.settings().silent,
    startTimer: (name, ms) => activity.startTimer(name, ms, null),
    timers: () => activity.timers(),
    hotkeys: opts.hotkeys,
    sleep: opts.sleep,
  });

  /** Macht den Server zum aktiven; `false`, wenn es ihn nicht gibt */
  function activate(match: (s: { id: number; relayId: string }) => boolean, why: string): boolean {
    const list = listServers(db);
    const index = list.findIndex(match);
    if (index < 0) return false;
    if (!list[index]!.active) cameras.leaving(true);
    const name = servers.use(index + 1);
    if (name) log('app', `Server ${name} aktiv${why}`);
    onChange();
    return !!name;
  }

  // Kämpfe (RCP-0048): ohne Zugang zu Benachrichtigungen und Protokoll; die Zeilen kommen vom Leser der Erkennung
  const fights: DesktopFights = createFights({
    db,
    store: createStore(db),
    now,
    log,
    active: () => servers.active(),
    wipeAt: (relayId) => wipeOf(relayId)?.wipeAt,
    self: () => account()?.steamId,
    source: () => autoServer.state(),
    // RCP-0061: getrackt wird nur am Companion-Server (er löst SteamIDs auf, RCP-0053); ohne Anmeldung nicht
    trackable: () => companion.configured(),
    // „Zuweisen …“ (RCP-0050): nur ID und Name der getrackten Spieler aus der Liste des Servers, ohne eigene Anfrage
    tracked: () => (companion.configured() ? companion.trackedPlayers() : undefined),
    onChange,
  });
  const autoServer: AutoServer = createAutoServer({
    store: createStore(db),
    // ohne Zugang zu den Dateien des Clients findet die Erkennung nichts
    files: opts.client?.files ?? { stat: async () => undefined, read: async () => undefined },
    env: opts.client?.env ?? { platform: 'none', env: {}, home: '' },
    now,
    servers: () => listServers(db),
    activate: (relayId) => !stopped && activate((s) => s.relayId === relayId, ' (automatisch erkannt)'),
    onDetected: (relayId) => activity.serverDetected(relayId),
    onChange,
    fights: { feed: (read, relayOf) => !stopped && fights.feed(read, relayOf) },
    pickFolder: opts.client?.pickFolder,
    log,
  });
  const update = createUpdateCheck({
    store: createStore(db),
    now,
    version: opts.updates?.version ?? '',
    source: opts.updates?.source,
    log,
    onChange,
    installer: opts.updates?.installer,
  });

  function onPush(owner: Account, entry: { stopped: boolean }, p: PushNotification): void {
    if (entry.stopped) return;
    const row = account();
    if (!row || row.steamId !== owner.steamId || row.pushIds.includes(p.id)) return;
    const pushIds = [...row.pushIds, p.id].slice(-PUSH_ID_LIMIT);
    db.update(accounts).set({ pushIds }).where(eq(accounts.fingerprint, LOCAL_OWNER)).run();
    log('rustplus', `Push ${p.channel} für ${owner.steamId}`);
    if (p.channel === 'alarm') {
      // wie im Bot: der Titel des Alarm-Pushs ist der Name des Smart Alarms aus der Kopplung
      if (typeof p.body.id === 'string') {
        devices.alarmed(p.body.id, printable(p.title, 100), now());
        activity.pushAlarm(p.body.id, p.title, p.message);
        automation.pushAlarm(p.body.id, p.title);
      }
      return;
    }
    if (p.channel !== 'pairing') return;
    const pairing = servers.store(owner, p.body);
    if (!pairing) return;
    if (pairing.kind === 'device') {
      guard('Geräte zuordnen', () => owners.set(owner.steamId, pairedDevice(p.body)));
      devices.paired();
    }
    log(
      'rustplus',
      pairing.kind === 'server'
        ? `Server gekoppelt: ${pairing.name}`
        : `${pairing.type} gekoppelt: ${pairing.name} (Server ${pairing.server})`,
    );
    onChange();
  }

  /** Startet den Push-Empfang im Hintergrund, ohne auf den Port zu warten. */
  function startListen(owner: Account): void {
    const entry: { stopped: boolean; handle?: { stop(): Promise<void> } } = { stopped: false };
    listener = entry;
    push
      .listen(owner.push, { persistentIds: owner.pushIds }, (p) => onPush(owner, entry, p))
      .then(
        (handle) => {
          if (entry.stopped) return handle.stop().catch(failed('Push-Empfang beenden'));
          entry.handle = handle;
          log('rustplus', `Push-Empfang für ${owner.steamId} gestartet`);
        },
        (e: unknown) => log('rustplus', `Push-Empfang für ${owner.steamId} fehlgeschlagen: ${String(e)}`),
      );
  }

  function stopListen(): Promise<void> {
    const entry = listener;
    listener = undefined;
    if (!entry) return Promise.resolve();
    entry.stopped = true;
    return entry.handle?.stop().catch(failed('Push-Empfang beenden')) ?? Promise.resolve();
  }

  /** Meldet bei Facepunch ab (so gut es geht). */
  async function unregister(row: Account): Promise<void> {
    try {
      await push.unregister(row.token, row.push);
    } catch (e) {
      log('rustplus', `Abmeldung von ${row.steamId} fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function summary(row: Account): AccountSummary {
    const t = now();
    const expired = row.status === 'expired' || row.expiresAt <= t;
    return {
      steamId: row.steamId,
      steamName: row.steamName,
      expiresAt: row.expiresAt,
      status: expired ? 'expired' : 'active',
      expiresSoon: !expired && row.expiresAt - t <= REMINDER_MS,
    };
  }

  async function doLink(input: string): Promise<LinkResult> {
    let login;
    try {
      login = await auth.exchange(input);
    } catch (e) {
      if (e instanceof RustPlusError && e.code === 'CODE_INVALID') {
        return {
          ok: false,
          reason: 'invalid',
          text: 'Die Anmeldung war ungültig oder abgelaufen. Bitte noch einmal koppeln.',
        };
      }
      log('rustplus', `Login fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
      const locked = lockAfter(e);
      if (locked) return locked;
      return {
        ok: false,
        reason: 'unavailable',
        text: 'Facepunch ist nicht erreichbar. Bitte später erneut versuchen.',
      };
    }
    let creds;
    try {
      // RCP-0069: beim Erneuern desselben Accounts das bestehende Gerät neu anmelden statt ein neues anzulegen
      const before = account();
      creds = await push.register(login.token, before?.steamId === login.steamId ? before.push : undefined);
    } catch (e) {
      log('rustplus', `Push-Registrierung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
      const locked = lockAfter(e);
      if (locked) return locked;
      return {
        ok: false,
        reason: 'push',
        text: 'Die Push-Registrierung bei Facepunch ist fehlgeschlagen. Bitte später erneut versuchen.',
      };
    }
    linkLock.cleared();
    const looked = await auth.steamName(login.steamId).catch(() => null);
    const previous = account();
    const renewal = previous?.steamId === login.steamId;
    // dasselbe Gerät: nicht abmelden, und die gemerkten Push-IDs bleiben (sonst stellt Google alte Pushes erneut zu)
    const reused = renewal && sameDevice(creds, previous.push);
    // Scheitert die Namensabfrage beim Erneuern, bleibt der bekannte Name (nicht die SteamID an seiner Stelle)
    const steamName = looked ?? (renewal ? previous.steamName : login.steamId);
    const row: Account = {
      fingerprint: LOCAL_OWNER,
      steamId: login.steamId,
      steamName,
      token: login.token,
      expiresAt: login.expiresAt,
      push: creds,
      status: 'active',
      pushIds: reused ? previous.pushIds : [],
      reminded: false,
      linkedAt: renewal ? previous.linkedAt : now(),
    };
    // Kein await zwischen Lesen und Schreiben: better-sqlite3 ist synchron
    db.transaction((tx) => {
      tx.delete(accounts)
        .where(or(eq(accounts.fingerprint, LOCAL_OWNER), eq(accounts.steamId, login.steamId)))
        .run();
      tx.insert(accounts).values(row).run();
      // Eine Erneuerung desselben Steam-Accounts behält die Spieler-Token
      if (!renewal) tx.delete(serverPlayers).where(eq(serverPlayers.fingerprint, LOCAL_OWNER)).run();
    });
    // ein anderer Account: die Türcodes des bisherigen gehören nicht ihm (RCP-0043); Basen mit Notiz bleiben
    if (!renewal) bases.forgetCodes();
    // ... und seine Geräte auch nicht: was bisher ohne Vermerk war, gilt als vom bisherigen Account gekoppelt
    if (!renewal && previous) guard('Geräte zuordnen', () => owners.stamp(previous.steamId));
    void stopListen();
    // die Verbindung wird mit dem neuen Token neu aufgebaut: vorher abbestellen
    cameras.leaving(false);
    servers.reselect();
    startListen(row);
    if (previous && !reused) await unregister(previous);
    log('rustplus', `${login.steamId} gekoppelt`);
    const history = await servers.importHistory(row);
    // der Verlauf nennt die Geräte, die dieser Account gekoppelt hat (falls er noch der gekoppelte ist)
    if (account()?.steamId === row.steamId) {
      guard('Geräte zuordnen', () =>
        owners.set(
          row.steamId,
          history.flatMap((e) => pairedDevice(e.body)),
        ),
      );
    }
    return { ok: true, steamName, expiresAt: login.expiresAt };
  }

  return {
    start() {
      // jeder Schritt für sich: scheitert einer, laufen die übrigen an; am Ende erfährt es der Aufrufer
      const failures: string[] = [];
      const step = (what: string, run: () => void) => {
        try {
          run();
        } catch (e) {
          failed(what)(e);
          failures.push(what);
        }
      };
      step('Push-Empfang', () => {
        const row = account();
        if (row && row.status === 'active' && row.expiresAt > now()) startListen(row);
      });
      step('Verbindung', () => servers.reselect());
      step('Timer', () => activity.start());
      step('Regeln und Hotkeys', () => automation.start());
      if (failures.length > 0) throw new Error(`Start unvollständig (${failures.join(', ')})`);
    },
    async stop() {
      stopped = true;
      // ein kopierter Türcode verschwindet aus der Zwischenablage (höchstens 0,5 s warten)
      await Promise.race([bases.stop(), new Promise((r) => setTimeout(r, 500))]);
      automation.stop();
      stats.stop();
      companion.stop();
      activity.stop();
      // erst abbestellen (höchstens 1,5 s), dann die Verbindung schließen
      await Promise.race([cameras.stop(), new Promise((r) => setTimeout(r, 1_500))]);
      // was noch auf seinen Platz wartet, endet mit einem Fehler; der Wecker der Drossel ist weg
      throttle.stop();
      servers.stop();
      await stopListen();
    },
    state() {
      const row = account();
      const connected = link.connected();
      const played = autoServer.lastPlayed();
      return {
        account: row ? summary(row) : null,
        servers: listServers(db).map((s) => {
          const lastPlayed = played.get(s.relayId);
          return lastPlayed === undefined ? s : { ...s, lastPlayed };
        }),
        connection: { connected, text: link.text() },
        linking,
      };
    },
    async link(input) {
      if (linking || stopped) {
        return { ok: false, reason: 'busy', text: 'Eine Kopplung läuft bereits.' };
      }
      // RCP-0069: während der Sperre kein Fenster und keine Anfrage
      const locked = lockedResult();
      if (locked) return locked;
      linking = true;
      onChange();
      try {
        const answer = await input();
        if (answer === null) return { ok: false, reason: 'cancelled', text: 'Kopplung abgebrochen.' };
        const before = account()?.steamId;
        const result = await doLink(answer);
        // RCP-0060: Erneuern als Betreiber erneuert im selben Zug den Account derselben SteamID am Companion-Server
        // (eigene Anmeldung für den Server, nie das Token der App); scheitert das, bleibt die eigene Kopplung gültig
        if (result.ok && before !== undefined && account()?.steamId === before && !stopped) {
          const server = await serverSetup.renewAlso(before).catch(() => ({
            ok: false,
            text: 'Am Companion-Server nicht erneuert.',
          }));
          if (server) return { ...result, server: { ok: server.ok, text: server.text ?? '' } };
        }
        return result;
      } finally {
        linking = false;
        onChange();
      }
    },
    async unlink() {
      const row = account();
      if (!row) return false;
      db.delete(accounts).where(eq(accounts.fingerprint, LOCAL_OWNER)).run();
      // mit der Kopplung gehen die Türcodes (RCP-0043); Basen mit Notiz bleiben
      bases.forgetCodes();
      // Geräte ohne Vermerk gelten als von diesem Account gekoppelt (ein später gekoppelter anderer fragt sie nicht ab)
      guard('Geräte zuordnen', () => owners.stamp(row.steamId));
      cameras.leaving(true);
      servers.forget(LOCAL_OWNER);
      // RCP-0060: die geteilte Sitzung der Anmeldefenster gehört zur Kopplung (Steam wieder abgemeldet)
      opts.clearLoginSession?.();
      await stopListen();
      await unregister(row);
      log('rustplus', `${row.steamId} entfernt`);
      onChange();
      return true;
    },
    overview: () => overview.read(),
    devices: () => devices.read(),
    switchDevice: (relayId, entityId, on) => devices.setSwitch(relayId, entityId, on),
    renameDevice: (relayId, entityId, name) => devices.rename(relayId, entityId, name),
    removeDevice: (relayId, entityId) => devices.remove(relayId, entityId),
    useServer: (id) => activate((s) => s.id === id, ''),
    autoServer,
    fights,
    update,
    automation: automation.api,
    activity: activity.api,
    map,
    stats,
    cameras,
    companion,
    serverSetup,
    bases,
    sharedBases,
    feedStats(samples) {
      const active = servers.active();
      const wipe = active && wipeOf(active.relayId);
      if (!active || !wipe) return false;
      for (const s of samples) {
        const team = parseTeam(s.team, wipe.mapSize);
        if (team) stats.sample(active.relayId, wipe, team, s.at);
      }
      stats.flush();
      onChange();
      return true;
    },
    startTimer: (name, ms) => activity.startTimer(name, ms, null),
    watch() {
      if (stopped) return;
      // jedes Modul für sich: wirft eines, laufen die anderen weiter (vor allem das Leeren der Zwischenablage)
      guard('Zwischenablage leeren', () => void bases.tick().catch(failed('Zwischenablage leeren')));
      guard('Protokoll (Verbindung)', () => activity.watch());
      // Companion-Server: höchstens alle 60 s die Trackerliste, dazu Team-Meldung und eigene Geräte (nur angemeldet)
      guard('Companion-Server', () => void companion.tick().catch(failed('Companion-Server')));
      guard('Regeln', () => automation.tick());
      guard('Kämpfe', () => fights.tick());
      guard('Beobachten', () => {
        // nur bei bestätigter Verbindung: steht bloß der WebSocket zum Relay, fragt die App nichts
        if (!servers.active() || !link.connected()) return;
        overview.read().catch(failed('Beobachten'));
        devices.read();
      });
    },
    tick() {
      // nach `stop()` kann die Datenbank schon zu sein
      if (stopped) return;
      const row = account();
      if (!row || row.status !== 'active' || row.expiresAt > now()) return;
      const same = and(
        eq(accounts.fingerprint, LOCAL_OWNER),
        eq(accounts.steamId, row.steamId),
        eq(accounts.expiresAt, row.expiresAt),
      );
      db.update(accounts).set({ status: 'expired' }).where(same).run();
      void stopListen();
      cameras.leaving(true);
      servers.reselect();
      log('rustplus', `Kopplung ${row.steamId} abgelaufen`);
      onChange();
    },
  };
}
