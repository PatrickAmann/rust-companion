// Kopplung und Server der Desktop-App auf den Bausteinen des Kerns (Ports, `createServerLink`, Tabellen).
// Eigene, kleinere Fassung der Kontologik aus `createApp`: ein lokaler Besitzer, kein Chat.
import { and, eq, or } from 'drizzle-orm';
import type { Battlemetrics } from '@rust-companion/core/battlemetrics/ports.js';
import type { Db } from '@rust-companion/core/db/index.js';
import { accounts, serverPlayers } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import {
  printable,
  RustPlusError,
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
import { createBases, type ClipboardPort, type DesktopBases } from './bases.js';
import { createCameras, type CameraRecord, type DesktopCameras, type ThumbCache } from './cameras.js';
import { createDevices, type DesktopDevices } from './devices.js';
import type { HotkeyPort } from './hotkeys.js';
import { linkState } from './link.js';
import { createMap, wipeKey, type DesktopMap, type MapCache } from './map.js';
import { createMapItems } from './mapitems.js';
import type { Notifier } from './notify.js';
import { createOverview, parseTeam } from './overview.js';
import type { ClientEnv, ClientFiles } from './rustclient.js';
import { createStore } from './settings.js';
import { listServers } from './servers.js';
import { createStats, type DesktopStats } from './stats.js';
import { createTracker, type DesktopTracker } from './tracker.js';
import { createUpdateCheck, type ReleaseSource, type UpdateCheck } from './update.js';

/** Besitzer aller Kopplungen der App (Spalte `accounts.fingerprint`; im Bot steht dort das Piscord-Mitglied) */
export const LOCAL_OWNER = 'desktop';
const PUSH_ID_LIMIT = 200;
export const REMINDER_MS = 3 * 24 * 3_600_000;

type Account = typeof accounts.$inferSelect;

export interface DesktopCore {
  /** Startet Push-Empfang und Verbindung für eine bestehende Kopplung */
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
  /** Hinweis auf eine neue Version (siehe `update.ts`) */
  update: UpdateCheck;
  /** Spieler und Tracker über Battlemetrics (siehe `tracker.ts`); `tick()` läuft über `watch()` */
  tracker: DesktopTracker;
  /** Szenen, Regeln, Zeitpläne, Hotkeys, Oil-Rig-Timer (siehe `automation.ts`) */
  automation: AutomationApi;
  /** Basen mit Notizen und Türcodes (siehe `bases.ts`); `tick()` läuft über `watch()` */
  bases: DesktopBases;
  /** Speist gestellte Team-Stände in die Statistik des aktiven Servers ein (Probe-Modus); `false` ohne bekannten Wipe */
  feedStats(samples: { at: number; team: unknown }[]): boolean;
  /** Legt einen Timer beliebiger Dauer für den aktiven Server an (Probe-Modus) */
  startTimer(name: string, ms: number): DeviceResult;
  /** Prüft den Ablauf der Kopplung; der Hauptprozess ruft es regelmäßig auf */
  tick(): void;
  /**
   * Beobachtet den aktiven Server im Hintergrund (Team, Geräte, Verbindung), damit dem Protokoll nichts entgeht;
   * der Hauptprozess ruft es alle 5 s auf. Die Module fragen dabei nicht häufiger als ihre eigenen Takte
   * (Team 15 s, Zeit 30 s, Info und Geräte 60 s).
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
  client?: { files: ClientFiles; env: ClientEnv };
  /** Version der App und Quelle des neuesten Release; ohne Quelle fragt die App nie */
  updates?: { version: string; source: ReleaseSource | undefined };
  /** Zugang zur Battlemetrics-API mit dem Token des Nutzers; ohne Angabe gibt es das Modul nicht (kein Netz in Tests) */
  battlemetrics?: (token: string) => Battlemetrics;
  /** Globale Hotkeys (RCP-0042); ohne Angabe gibt es keine */
  hotkeys?: HotkeyPort;
  /** Zwischenablage für Türcodes (RCP-0043); ohne Angabe lässt sich nichts kopieren */
  clipboard?: ClipboardPort;
}): DesktopCore {
  const { db, auth, push, relay, log, onChange } = opts;
  const now = opts.now ?? Date.now;
  let linking = false;
  let stopped = false;
  let listener: { stopped: boolean; handle?: { stop(): Promise<void> } } | undefined;

  const account = () => db.select().from(accounts).where(eq(accounts.fingerprint, LOCAL_OWNER)).get();
  const failed = (what: string) => (e: unknown) => log('app', `${what} fehlgeschlagen: ${String(e)}`);

  const servers = createServerLink({
    db,
    auth,
    relay,
    now,
    log,
    memberName: () => account()?.steamName,
    formatDuration: (ms) => `${Math.max(0, Math.floor(ms / 60_000))} min`,
    onConnected: () => {
      confirmed = servers.connectionId();
      devices.connected();
      activity.connected();
      cameras.connected();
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
      // getrennt: scheitert das Protokoll, erfasst die Statistik den Stand trotzdem (und umgekehrt)
      try {
        activity.team(relayId, connectionId, team);
      } catch (e) {
        log('app', `Team-Ereignisse fehlgeschlagen: ${String(e)}`);
      }
      stats.team(relayId, team);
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
    return info && info.mapSize > 0 ? { key: wipeKey(info), wipeAt: info.wipeAt, mapSize: info.mapSize } : undefined;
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
  const devices: DesktopDevices = createDevices({
    db,
    servers,
    now,
    log,
    onChange,
    link,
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
    enemies: (relayId, at) => tracker.alarmLines(relayId, at),
  });
  // Battlemetrics-Modul des Kerns ohne Chat (RCP-0041): eigene Quelle, unabhängig von der Rust+-Verbindung
  const tracker: DesktopTracker = createTracker({
    db,
    store: createStore(db),
    active: () => servers.active(),
    now,
    log,
    api: opts.battlemetrics,
    onEvent: (e) => activity.tracker(e),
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
    bases: (relayId, wipe) => bases.markerNames(relayId, wipe),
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
    say: (text) => activity.say(text),
    startTimer: (name, ms) => activity.startTimer(name, ms, null),
    timers: () => activity.api.state().timers,
    hotkeys: opts.hotkeys,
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

  const autoServer = createAutoServer({
    store: createStore(db),
    // ohne Zugang zu den Dateien des Clients findet die Erkennung nichts
    files: opts.client?.files ?? { stat: async () => undefined, read: async () => undefined },
    env: opts.client?.env ?? { platform: 'none', env: {}, home: '' },
    now,
    servers: () => listServers(db),
    activate: (relayId) => !stopped && activate((s) => s.relayId === relayId, ' (automatisch erkannt)'),
    onDetected: (relayId) => activity.serverDetected(relayId),
    onChange,
    log,
  });
  const update = createUpdateCheck({
    store: createStore(db),
    now,
    version: opts.updates?.version ?? '',
    source: opts.updates?.source,
    log,
    onChange,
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
    if (pairing.kind === 'device') devices.paired();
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
      return {
        ok: false,
        reason: 'unavailable',
        text: 'Facepunch ist nicht erreichbar. Bitte später erneut versuchen.',
      };
    }
    let creds;
    try {
      creds = await push.register(login.token);
    } catch (e) {
      log('rustplus', `Push-Registrierung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
      return {
        ok: false,
        reason: 'push',
        text: 'Die Push-Registrierung bei Facepunch ist fehlgeschlagen. Bitte noch einmal koppeln.',
      };
    }
    const steamName = (await auth.steamName(login.steamId).catch(() => null)) ?? login.steamId;
    const previous = account();
    const renewal = previous?.steamId === login.steamId;
    const row: Account = {
      fingerprint: LOCAL_OWNER,
      steamId: login.steamId,
      steamName,
      token: login.token,
      expiresAt: login.expiresAt,
      push: creds,
      status: 'active',
      pushIds: [],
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
    void stopListen();
    // die Verbindung wird mit dem neuen Token neu aufgebaut: vorher abbestellen
    cameras.leaving(false);
    servers.reselect();
    startListen(row);
    if (previous) await unregister(previous);
    log('rustplus', `${login.steamId} gekoppelt`);
    await servers.importHistory(row);
    return { ok: true, steamName, expiresAt: login.expiresAt };
  }

  return {
    start() {
      const row = account();
      if (row && row.status === 'active' && row.expiresAt > now()) startListen(row);
      servers.reselect();
      activity.start();
      automation.start();
    },
    async stop() {
      stopped = true;
      // ein kopierter Türcode verschwindet aus der Zwischenablage (höchstens 0,5 s warten)
      await Promise.race([bases.stop(), new Promise((r) => setTimeout(r, 500))]);
      automation.stop();
      stats.stop();
      tracker.stop();
      activity.stop();
      // erst abbestellen (höchstens 1,5 s), dann die Verbindung schließen
      await Promise.race([cameras.stop(), new Promise((r) => setTimeout(r, 1_500))]);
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
      linking = true;
      onChange();
      try {
        const answer = await input();
        if (answer === null) return { ok: false, reason: 'cancelled', text: 'Kopplung abgebrochen.' };
        return await doLink(answer);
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
      cameras.leaving(true);
      servers.forget(LOCAL_OWNER);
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
    update,
    automation: automation.api,
    activity: activity.api,
    map,
    stats,
    cameras,
    tracker,
    bases,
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
      activity.watch();
      // Battlemetrics: `tick()` fragt höchstens alle 60 s und nur mit Token und aktivem Server
      tracker.tick().catch(failed('Battlemetrics'));
      automation.tick();
      // Zwischenablage nach einem kopierten Türcode leeren
      void bases.tick();
      // nur bei bestätigter Verbindung: steht bloß der WebSocket zum Relay, fragt die App nichts
      if (!servers.active() || !link.connected()) return;
      overview.read().catch(failed('Beobachten'));
      devices.read();
    },
    tick() {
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
