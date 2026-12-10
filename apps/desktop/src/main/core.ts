// Kopplung und Server der Desktop-App auf den Bausteinen des Kerns (Ports, `createServerLink`, Tabellen).
// Eigene, kleinere Fassung der Kontologik aus `createApp`: ein lokaler Besitzer, kein Chat.
import { and, eq, or } from 'drizzle-orm';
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
import { createDevices, type DesktopDevices } from './devices.js';
import { createOverview } from './overview.js';
import { listServers } from './servers.js';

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
  /** Prüft den Ablauf der Kopplung; der Hauptprozess ruft es regelmäßig auf */
  tick(): void;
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
      devices.connected();
      onChange();
    },
    onBroadcast: (b) => devices.broadcast(b),
  });

  const overview = createOverview({ db, servers, now, log });
  // erst nach `servers` (braucht die Verbindung); dessen Rückrufe kommen frühestens nach dem Verbinden
  const devices: DesktopDevices = createDevices({ db, servers, now, log, onChange });

  function onPush(owner: Account, entry: { stopped: boolean }, p: PushNotification): void {
    if (entry.stopped) return;
    const row = account();
    if (!row || row.steamId !== owner.steamId || row.pushIds.includes(p.id)) return;
    const pushIds = [...row.pushIds, p.id].slice(-PUSH_ID_LIMIT);
    db.update(accounts).set({ pushIds }).where(eq(accounts.fingerprint, LOCAL_OWNER)).run();
    log('rustplus', `Push ${p.channel} für ${owner.steamId}`);
    if (p.channel === 'alarm') {
      // wie im Bot: der Titel des Alarm-Pushs ist der Name des Smart Alarms aus der Kopplung
      if (typeof p.body.id === 'string') devices.alarmed(p.body.id, printable(p.title, 100), now());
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
    void stopListen();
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
    },
    async stop() {
      stopped = true;
      servers.stop();
      await stopListen();
    },
    state() {
      const row = account();
      const connected = servers.connected();
      return {
        account: row ? summary(row) : null,
        servers: listServers(db),
        connection: { connected, text: connected ? 'verbunden' : servers.reason() },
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
    useServer(id) {
      const index = listServers(db).findIndex((s) => s.id === id);
      if (index < 0) return false;
      const name = servers.use(index + 1);
      if (name) log('app', `Server ${name} aktiv`);
      onChange();
      return !!name;
    },
    tick() {
      overview.tick();
      const row = account();
      if (!row || row.status !== 'active' || row.expiresAt > now()) return;
      const same = and(
        eq(accounts.fingerprint, LOCAL_OWNER),
        eq(accounts.steamId, row.steamId),
        eq(accounts.expiresAt, row.expiresAt),
      );
      db.update(accounts).set({ status: 'expired' }).where(same).run();
      void stopListen();
      servers.reselect();
      log('rustplus', `Kopplung ${row.steamId} abgelaufen`);
      onChange();
    },
  };
}
