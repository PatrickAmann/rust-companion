// Server, Geräte, aktiver Server, Haupt-Account und die Verbindung zum aktiven Server über das Relay.
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from './db/index.js';
import { accounts, devices, rustState, serverPlayers, servers } from './db/schema.js';
import type { Log } from './log.js';
import {
  printable,
  type HistoryEntry,
  type RelayConnection,
  RustPlusError,
  type RustPlusAuth,
  type RustPlusRelay,
} from './rustplus/ports.js';

/**
 * Besitzer (`accounts.fingerprint`) eines über die App gekoppelten Accounts (RCP-0057): `app:` und eine Zufallskennung.
 * Piscord-Fingerprints haben diese Form nie; solche Accounts gehören keinem Piscord-Mitglied (keine DMs, keine
 * Erwähnungen). Die Kennung enthält bewusst keine SteamID (sie steht in Logzeilen und Anzeigen statt eines Namens).
 */
export const APP_OWNER_PREFIX = 'app:';
export const isAppOwner = (fingerprint: string): boolean => fingerprint.startsWith(APP_OWNER_PREFIX);

const RECONNECT_DELAYS_MS = [5_000, 15_000, 60_000];
/** Das Relay lehnt schon den Verbindungsaufbau ab: das Token der Kopplung gilt bei Facepunch nicht mehr. */
const REJECTED = /^HTTP 40[13]$/;
/** Ab der dritten Ablehnung in Folge nur noch selten versuchen; eine neue Kopplung verbindet sofort. */
const REJECTED_AFTER = 3;
const REJECTED_DELAY_MS = 15 * 60_000;
const DEVICE_TYPES: Record<number, string> = { 1: 'Smart Switch', 2: 'Smart Alarm', 3: 'Storage Monitor' };

type Account = typeof accounts.$inferSelect;
type Target = { relayId: string; fingerprint: string; playerId: string; playerToken: string; token: string };

export type Pairing = { kind: 'server'; name: string } | { kind: 'device'; type: string; name: string; server: string };

export interface TeamMember {
  steamId: string;
  name: string;
  online: boolean;
}

const TEAM_WAIT_MS = 5_000;
const TEAM_POLL_MS = 100;

/** Aktive Kopplungen mit Spieler-Token für den Server, früheste zuerst */
function candidatesOf(db: Db, now: number, relayId: string): (Target & { steamId: string })[] {
  return db
    .select({ account: accounts, player: serverPlayers })
    .from(serverPlayers)
    .innerJoin(accounts, eq(accounts.fingerprint, serverPlayers.fingerprint))
    .where(and(eq(serverPlayers.relayId, relayId), eq(accounts.status, 'active')))
    .orderBy(asc(accounts.linkedAt), asc(serverPlayers.id))
    .all()
    .filter((c) => c.account.expiresAt > now)
    .map((c) => ({
      relayId,
      fingerprint: c.account.fingerprint,
      steamId: c.account.steamId,
      playerId: c.player.playerId,
      playerToken: c.player.playerToken,
      token: c.account.token,
    }));
}

/** Haupt-Account für den Server: gesetzter, sonst der am frühesten gekoppelte mit Spieler-Token */
function pickOf(db: Db, now: number, relayId: string): (Target & { steamId: string }) | undefined {
  const all = candidatesOf(db, now, relayId);
  const main = db.select().from(rustState).where(eq(rustState.key, 'mainAccount')).get()?.value;
  return all.find((c) => c.fingerprint === main) ?? all[0];
}

/**
 * SteamID des Haupt-Accounts für den aktiven Server ohne Verbindung (RCP-0053: Piscord handelt als dessen Nutzer).
 * Wie die Verbindung: gesetzter, sonst der am frühesten gekoppelte Account mit gültiger Kopplung und Spieler-Token.
 * Ist keine Kopplung gültig, gilt derselbe Vorrang unter allen Accounts mit Spieler-Token für den Server (auch
 * abgelaufene): die Trackerliste verschwindet nicht, nur weil eine Kopplung abläuft. `undefined` ohne aktiven Server
 * oder ohne Account mit Spieler-Token. `valid`: gültige Kopplung (Nacharbeit RCP-0053: nur dann Zulassung und
 * Übernahme der alten Liste).
 */
export function mainSteamId(db: Db, now: number): { relayId: string; steamId: string; valid: boolean } | undefined {
  const relayId = db.select().from(rustState).where(eq(rustState.key, 'activeServer')).get()?.value;
  if (!relayId || !db.select().from(servers).where(eq(servers.relayId, relayId)).get()) return undefined;
  const pick = pickOf(db, now, relayId);
  if (pick) return { relayId, steamId: pick.steamId, valid: true };
  const all = db
    .select({ fingerprint: accounts.fingerprint, steamId: accounts.steamId })
    .from(serverPlayers)
    .innerJoin(accounts, eq(accounts.fingerprint, serverPlayers.fingerprint))
    .where(eq(serverPlayers.relayId, relayId))
    .orderBy(asc(accounts.linkedAt), asc(serverPlayers.id))
    .all();
  const main = db.select().from(rustState).where(eq(rustState.key, 'mainAccount')).get()?.value;
  const found = all.find((a) => a.fingerprint === main) ?? all[0];
  return found && { relayId, steamId: found.steamId, valid: false };
}

export interface ServerLink {
  /**
   * Übernimmt `server`/`entity` aus Push oder Verlauf; `undefined` bei anderem oder unvollständigem Inhalt. `at`:
   * Zeitpunkt der Kopplung (RCP-0057, „zuletzt gekoppelt“; ohne Angabe jetzt)
   */
  store(account: Account, body: Record<string, unknown>, at?: number): Pairing | undefined;
  /** Übernimmt die Pairings aus Facepunchs Verlauf (ohne DM), danach neu auswählen */
  importHistory(account: Account): Promise<HistoryEntry[]>;
  /** Aktiver Server oder `undefined` */
  active(): { relayId: string; name: string } | undefined;
  /** Spielteam des Servers (`getTeamInfo`); `undefined` bei Fehler oder nach 5 s ohne Antwort (Uhr der App) */
  team(relayId: string): Promise<TeamMember[] | undefined>;
  list(): { name: string; active: boolean }[];
  /** Wechselt den aktiven Server (1-basiert); liefert dessen Namen oder `undefined` */
  use(n: number): string | undefined;
  /** Wechselt den aktiven Server nach Relay-ID (RCP-0057); liefert dessen Namen oder `undefined` */
  select(relayId: string): string | undefined;
  /** Seit wann die Verbindung zum aktiven Server besteht (RCP-0057); ohne Verbindung `undefined` */
  connectedSince(): number | undefined;
  /** Setzt den Haupt-Account, wenn er eine aktive Kopplung mit Spieler-Token für den aktiven Server hat */
  setMain(fingerprint: string): boolean;
  /** Löscht die Spieler-Token eines Accounts (Entkoppeln, Neukopplung) */
  forget(fingerprint: string): void;
  /** Wählt Server und Haupt-Account neu und verbindet bei Änderung neu */
  reselect(): void;
  /** Zeilen für `!rust status` */
  statusLines(): string[];
  /** Grund, warum keine Verbindung besteht (Text der Zeile `Rust+: …`); mit Verbindung `nicht verbunden` */
  reason(): string;
  /** Schickt einen `AppRequest` über die Verbindung zum aktiven Server; ohne Verbindung `RustPlusError('UNAVAILABLE')` */
  request(body: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Besteht die Verbindung zum aktiven Server? */
  connected(): boolean;
  /** SteamID des Accounts der bestehenden Verbindung zum aktiven Server; ohne Verbindung `undefined` */
  playerId(): string | undefined;
  /** Zähler, der mit jeder neuen Verbindung wächst; für die bestehende Verbindung zum aktiven Server, sonst `undefined` */
  connectionId(): number | undefined;
  stop(): void;
}

export function createServerLink(opts: {
  db: Db;
  auth: RustPlusAuth;
  relay: RustPlusRelay;
  now: () => number;
  log: Log;
  memberName: (fingerprint: string) => string | undefined;
  formatDuration: (ms: number) => string;
  /** nach jeder erfolgreichen Verbindung (Antwort auf `getInfo`) */
  onConnected?: () => void;
  /** für jede Broadcast-Nachricht der Verbindung zum aktiven Server */
  onBroadcast?: (b: Record<string, unknown>) => void;
}): ServerLink {
  const { db, auth, relay, now, log, memberName, formatDuration, onConnected, onBroadcast } = opts;

  let stopped = false;
  let generation = 0;
  let currentKey: string | undefined;
  let conn: RelayConnection | undefined;
  let timer: NodeJS.Timeout | undefined;
  let attempt = 0;
  let rejected = 0;
  let connectedAt: number | undefined;
  let connections = 0;
  let connPlayerId: string | undefined;
  let players: { players: number; maxPlayers: number } | undefined;
  let reason = 'verbindet';
  /** offene Kurzzeitverbindungen der Team-Abfrage */
  const temps = new Set<RelayConnection>();

  const getState = (key: string) => db.select().from(rustState).where(eq(rustState.key, key)).get()?.value;
  const setState = (key: string, value: string) =>
    db.insert(rustState).values({ key, value }).onConflictDoUpdate({ target: rustState.key, set: { value } }).run();
  const serverRows = () => db.select().from(servers).orderBy(asc(servers.id)).all();
  const serverName = (relayId: string) => db.select().from(servers).where(eq(servers.relayId, relayId)).get()?.name;

  function activeServer() {
    const relayId = getState('activeServer');
    return relayId ? db.select().from(servers).where(eq(servers.relayId, relayId)).get() : undefined;
  }

  const candidates = (relayId: string): Target[] => candidatesOf(db, now(), relayId);

  function pickFor(relayId: string): Target | undefined {
    return pickOf(db, now(), relayId);
  }

  function pickTarget(): Target | undefined {
    const server = activeServer();
    return server && pickFor(server.relayId);
  }

  /** Antwort von `getTeamInfo` oder Fehler; ohne Antwort nach 5 s (Uhr der App) `undefined` */
  async function team(relayId: string): Promise<TeamMember[] | undefined> {
    const started = now();
    let poll: NodeJS.Timeout | undefined;
    let temp: RelayConnection | undefined;
    const deadline = new Promise<undefined>((resolve) => {
      poll = setInterval(() => now() - started >= TEAM_WAIT_MS && resolve(undefined), TEAM_POLL_MS);
      poll.unref();
    });
    const ask = async (c: () => RelayConnection | undefined): Promise<TeamMember[] | undefined> => {
      const res = await c()?.request({ getTeamInfo: {} });
      const members = (res?.teamInfo as { members?: unknown } | undefined)?.members;
      if (!Array.isArray(members)) return undefined;
      return members.map((m: { steamId?: unknown; name?: unknown; isOnline?: unknown }) => ({
        steamId: String(m.steamId ?? ''),
        name: printable(String(m.name ?? ''), 50),
        online: m.isOnline === true,
      }));
    };
    const query = (async () => {
      if (activeServer()?.relayId === relayId && conn && connectedAt !== undefined) return ask(() => conn);
      const target = pickFor(relayId);
      if (!target) return undefined;
      return new Promise<TeamMember[] | undefined>((resolve, reject) => {
        let asked = false;
        temp = relay.connect(
          { serverId: relayId, token: target.token, playerId: target.playerId, playerToken: target.playerToken },
          {
            status(s, why) {
              if (s === 'closed') return reject(new Error(why ?? 'getrennt'));
              if (s !== 'connected' || asked) return;
              asked = true;
              // erst nach der Rückkehr von `relay.connect` steht `temp`
              void Promise.resolve()
                .then(() => ask(() => temp))
                .then(resolve, reject);
            },
            broadcast() {},
          },
        );
        temps.add(temp);
      });
    })();
    try {
      return await Promise.race([query, deadline]);
    } catch (e) {
      log('rustplus', `getTeamInfo für ${relayId} fehlgeschlagen: ${String(e)}`);
      return undefined;
    } finally {
      clearInterval(poll);
      temp?.close();
      if (temp) temps.delete(temp);
      query.catch(() => {});
    }
  }

  function teardown(): void {
    generation += 1;
    clearTimeout(timer);
    timer = undefined;
    conn?.close();
    conn = undefined;
    connectedAt = undefined;
    players = undefined;
  }

  function open(target: Target): void {
    const gen = generation;
    let ended = false;
    const onClosed = (raw: string) => {
      if (gen !== generation || ended) return;
      ended = true;
      const cause = printable(raw, 80) || 'getrennt';
      rejected = REJECTED.test(cause) ? rejected + 1 : 0;
      const why = rejected ? `von Facepunch abgelehnt (${cause}), Kopplung erneuern` : cause;
      conn?.close();
      conn = undefined;
      connectedAt = undefined;
      players = undefined;
      reason = why;
      const delay =
        rejected >= REJECTED_AFTER
          ? REJECTED_DELAY_MS
          : (RECONNECT_DELAYS_MS[attempt] ?? RECONNECT_DELAYS_MS[RECONNECT_DELAYS_MS.length - 1]!);
      attempt += 1;
      log('rustplus', `Verbindung zu ${target.relayId} geschlossen (${why}), neuer Versuch in ${delay / 1000} s`);
      timer = setTimeout(() => {
        timer = undefined;
        if (gen === generation) reselect(true);
      }, delay);
    };
    reason = 'verbindet';
    connPlayerId = target.playerId;
    try {
      conn = relay.connect(
        { serverId: target.relayId, token: target.token, playerId: target.playerId, playerToken: target.playerToken },
        {
          status(s, why) {
            if (gen !== generation) return;
            if (s === 'closed') return onClosed(why ?? 'getrennt');
            if (s === 'connecting') return;
            connectedAt = now();
            connections += 1;
            log('rustplus', `Verbunden mit ${target.relayId}`);
            // erst nach der Rückkehr von `relay.connect`, denn erst dann steht `conn`
            void Promise.resolve()
              .then(() => conn?.request({ getInfo: {} }))
              .then(
                (res) => {
                  if (gen !== generation) return;
                  const info = res?.info as { players?: unknown; maxPlayers?: unknown } | undefined;
                  if (!info) return onClosed('Server antwortet nicht');
                  attempt = 0;
                  rejected = 0;
                  players = { players: Number(info.players ?? 0), maxPlayers: Number(info.maxPlayers ?? 0) };
                  onConnected?.();
                },
                (e: unknown) => {
                  if (gen !== generation || ended) return;
                  log('rustplus', `getInfo fehlgeschlagen: ${String(e)}`);
                  onClosed('Server antwortet nicht');
                },
              );
          },
          broadcast(b) {
            if (gen === generation) onBroadcast?.(b);
          },
        },
      );
    } catch (e) {
      onClosed(e instanceof Error ? e.message : String(e));
    }
  }

  function reselect(force = false): void {
    if (stopped) return;
    const target = pickTarget();
    const key =
      target && JSON.stringify([target.relayId, target.fingerprint, target.playerId, target.playerToken, target.token]);
    if (!force && key === currentKey) return;
    teardown();
    currentKey = key;
    if (!force) {
      attempt = 0;
      rejected = 0;
    }
    if (target) open(target);
  }

  function store(account: Account, body: Record<string, unknown>, at = now()): Pairing | undefined {
    const relayId = typeof body.id === 'string' ? body.id : '';
    if (!relayId) return undefined;
    // Der Account kann seit dem Netzaufruf (Verlauf) entkoppelt oder ersetzt worden sein
    const row = db.select().from(accounts).where(eq(accounts.fingerprint, account.fingerprint)).get();
    if (!row || row.steamId !== account.steamId) return undefined;
    if (body.type === 'server') {
      const name = (typeof body.name === 'string' && printable(body.name, 100)) || relayId;
      const playerId = String(body.playerId ?? '');
      const playerToken = String(body.playerToken ?? '');
      if (!/^\d+$/.test(playerId) || !/^-?\d+$/.test(playerToken)) return undefined;
      db.transaction((tx) => {
        tx.insert(servers)
          .values({ relayId, name, pairedAt: at })
          .onConflictDoUpdate({
            target: servers.relayId,
            set: { name, pairedAt: sql`max(coalesce(${servers.pairedAt}, 0), ${at})` },
          })
          .run();
        tx.insert(serverPlayers)
          .values({ fingerprint: account.fingerprint, relayId, playerId, playerToken })
          .onConflictDoUpdate({
            target: [serverPlayers.fingerprint, serverPlayers.relayId],
            set: { playerId, playerToken },
          })
          .run();
      });
      if (!activeServer()) setState('activeServer', relayId);
      return { kind: 'server', name };
    }
    if (body.type === 'entity') {
      const entityId = String(body.entityId ?? '');
      if (!/^\d+$/.test(entityId)) return undefined;
      const type = DEVICE_TYPES[Number(body.entityType)] ?? 'Gerät';
      const name = (typeof body.entityName === 'string' && printable(body.entityName, 100)) || type;
      db.insert(devices)
        .values({ relayId, entityId, type, name })
        .onConflictDoUpdate({ target: [devices.relayId, devices.entityId], set: { type, name } })
        .run();
      return {
        kind: 'device',
        type,
        name,
        server: serverName(relayId) ?? (typeof body.name === 'string' ? printable(body.name, 100) : relayId),
      };
    }
    return undefined;
  }

  /** Warum keine Verbindung besteht; `undefined` bei bestehender Verbindung */
  function problem(): string | undefined {
    if (!activeServer()) return 'kein Server gekoppelt';
    if (!pickTarget()) return 'keine gültige Kopplung für diesen Server';
    if (connectedAt === undefined) return `nicht verbunden: ${reason}`;
    return undefined;
  }

  return {
    store(account, body, at) {
      const stored = store(account, body, at);
      if (stored) reselect();
      return stored;
    },
    async importHistory(account) {
      try {
        const entries = await auth.history(account.token);
        for (const e of [...entries].sort((a, b) => a.at - b.at)) store(account, e.body, e.at > 0 ? e.at : now());
        reselect();
        return entries;
      } catch (e) {
        // RCP-0057: SteamIDs nie im Log
        log('rustplus', `Verlauf eines Accounts nicht lesbar: ${String(e)}`);
        return [];
      }
    },
    active() {
      const server = activeServer();
      return server && { relayId: server.relayId, name: server.name };
    },
    team,
    list() {
      const active = getState('activeServer');
      return serverRows().map((s) => ({ name: s.name, active: s.relayId === active }));
    },
    use(n) {
      const server = serverRows()[n - 1];
      if (!server) return undefined;
      setState('activeServer', server.relayId);
      reselect();
      return server.name;
    },
    select(relayId) {
      const server = db.select().from(servers).where(eq(servers.relayId, relayId)).get();
      if (!server) return undefined;
      setState('activeServer', server.relayId);
      reselect();
      return server.name;
    },
    connectedSince: () => (activeServer() !== undefined && pickTarget() !== undefined ? connectedAt : undefined),
    setMain(fingerprint) {
      const server = activeServer();
      if (!server || !candidates(server.relayId).some((c) => c.fingerprint === fingerprint)) return false;
      setState('mainAccount', fingerprint);
      reselect();
      return true;
    },
    forget(fingerprint) {
      db.delete(serverPlayers).where(eq(serverPlayers.fingerprint, fingerprint)).run();
      reselect();
    },
    reselect: () => reselect(),
    async request(body) {
      if (!conn || connectedAt === undefined) throw new RustPlusError('UNAVAILABLE', 'nicht verbunden');
      return conn.request(body);
    },
    playerId: () => (conn && connectedAt !== undefined ? connPlayerId : undefined),
    connectionId: () => (conn && connectedAt !== undefined && activeServer() !== undefined ? connections : undefined),
    connected: () => connectedAt !== undefined && activeServer() !== undefined && pickTarget() !== undefined,
    reason: () => problem() ?? 'nicht verbunden',
    statusLines() {
      const server = activeServer();
      const target = pickTarget();
      const why = problem();
      if (why) return [`Rust+: ${why}`];
      if (!server || !target || connectedAt === undefined) return [];
      const lines = [`Server: ${server.name}`];
      if (players) lines.push(`Spieler: ${players.players}/${players.maxPlayers}`);
      lines.push(`Haupt-Account: ${memberName(target.fingerprint) ?? target.fingerprint}`);
      lines.push(`verbunden seit ${formatDuration(now() - connectedAt)}`);
      return lines;
    },
    stop() {
      stopped = true;
      for (const c of temps) c.close();
      temps.clear();
      teardown();
      currentKey = undefined;
    },
  };
}
