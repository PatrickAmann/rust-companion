// Nutzer des Companion-Servers (RCP-0052): per Steam angemeldete, zugelassene Steam-Accounts (`api_users`) und ihre
// Geräte (`api_tokens` mit `user_id`). Kommandozeile `user list|block|unblock|operator`.
// RCP-0060: zugelassen wird ohne Beitrittscode: der erste Nutzer (wird Betreiber, `first`), über das Team (`team`),
// als Haupt-Account (`main`) oder als Betreiber (`operator`). `code` tragen Nutzer, die früher mit dem Beitrittscode
// zugelassen wurden; sie bleiben zugelassen. Die Zulassung ist dauerhaft.
// RCP-0057: Betreiber (`api_users.operator`) dürfen den Server einrichten; der Mensch am Host macht Nutzer dazu
// (`user operator <SteamID> [off]` oder `RC_API_OPERATORS`).
// SteamIDs stehen nie im Log; die Kommandozeile zeigt sie dem Betreiber auf dem Host.
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { apiTeamReports, apiTokens, apiUsers, bmTracked, servers } from '@rust-companion/core/db/schema.js';
import { checkpointNow, dropCodesOf } from './sharedbases.js';
import { withDataDb } from './tokens.js';

/** SteamID64 eines Einzel-Accounts */
export const STEAM_ID_RE = /^7656\d{13}$/;

export type UserRow = typeof apiUsers.$inferSelect;

/**
 * Art der Zulassung (`api_users.admitted_by`): `team` über das Team (RCP-0060), `first` erster Nutzer und Betreiber
 * (RCP-0060), `operator` Betreiber (RCP-0057), `main` Haupt-Account des Bots; `code` früher mit Beitrittscode
 * (RCP-0052, nur Bestand), `revoked` früherer Haupt-Account (braucht bei der nächsten Anmeldung eine Zulassung)
 */
export type AdmittedBy = 'team' | 'first' | 'operator' | 'main' | 'code' | 'revoked';

export interface DeviceInfo {
  id: number;
  name: string;
  createdAt: number;
  lastUsed: number | null;
}

export interface UserStore {
  byId(id: number): UserRow | undefined;
  bySteamId(steamId: string): UserRow | undefined;
  /**
   * Lässt einen Steam-Account zu (neue Zeile, `admitted_by` = `via`); gibt es ihn schon, die bestehende Zeile (ein
   * früherer Haupt-Account, `revoked`, gilt danach als über `via` zugelassen)
   */
  admit(steamId: string, via: AdmittedBy): UserRow;
  /**
   * RCP-0060: Gibt es noch keinen Betreiber (keinen Nutzer mit `operator`, auch keinen gesperrten), wird der Account
   * zugelassen und Betreiber (`first`); sonst `undefined`. Eine Transaktion (`BEGIN IMMEDIATE`): von zwei
   * gleichzeitigen ersten Anmeldungen wird genau eine Betreiber, auch über Prozesse hinweg (Kommandozeile).
   */
  admitFirst(steamId: string): UserRow | undefined;
  /** „zuletzt gesehen“ jetzt */
  seen(id: number): void;
  /** nicht widerrufene Geräte des Nutzers, älteste zuerst */
  devices(userId: number): DeviceInfo[];
  /** Widerruft ein eigenes, nicht widerrufenes Gerät; `undefined`, wenn es kein solches gibt */
  revokeDevice(userId: number, deviceId: number): DeviceInfo | undefined;
  /**
   * Sperrt den Account und widerruft alle seine Geräte; löscht seine geteilten Türcodes (RCP-0055, mit
   * `secure_delete`); `undefined` ohne Nutzer
   */
  block(steamId: string): { devices: number; codes: number } | undefined;
  /** Hebt die Sperre auf (widerrufene Geräte bleiben widerrufen); `false` ohne gesperrten Nutzer */
  unblock(steamId: string): boolean;
  /**
   * Betreiber-Rolle (RCP-0057). `on`: setzt sie; ein Nutzer, der nur über den Haupt-Account zugelassen war oder ihn
   * verloren hat (`main`/`revoked`), gilt danach als Betreiber zugelassen (`operator`), damit ein Wechsel des
   * Haupt-Accounts ihn nicht aussperrt. Ohne Nutzer: mit `create` neu angelegt (als Betreiber zugelassen), sonst
   * `missing`. `off`: nimmt nur die Rolle (die Zulassung bleibt). Liefert, ob sich etwas geändert hat.
   */
  setOperator(steamId: string, on: boolean, create?: boolean): 'changed' | 'unchanged' | 'missing';
  /** mit Geräten und den Rust-Servern, auf denen der Nutzer Einträge hat (Nacharbeit RCP-0053) */
  list(): (UserRow & { devices: DeviceInfo[]; trackers: { server: string; entries: number }[] })[];
}

export function createUserStore(db: Db, now: () => number = Date.now): UserStore {
  const devices = (userId: number): DeviceInfo[] =>
    db
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        createdAt: apiTokens.createdAt,
        lastUsed: apiTokens.lastUsed,
      })
      .from(apiTokens)
      .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
      .orderBy(asc(apiTokens.id))
      .all();
  /** Rust-Server mit Einträgen des Nutzers; Name aus seiner Meldung oder der Serverliste des Bots */
  const trackersOf = (userId: number) => {
    const counts = new Map<string, number>();
    for (const r of db
      .select({ relayId: bmTracked.relayId })
      .from(bmTracked)
      .where(eq(bmTracked.ownerId, userId))
      .all())
      counts.set(r.relayId, (counts.get(r.relayId) ?? 0) + 1);
    return [...counts].map(([relayId, entries]) => {
      const report = db
        .select({ name: apiTeamReports.serverName })
        .from(apiTeamReports)
        .where(and(eq(apiTeamReports.userId, userId), eq(apiTeamReports.relayId, relayId)))
        .get();
      const known = db.select({ name: servers.name }).from(servers).where(eq(servers.relayId, relayId)).get();
      return { server: report?.name ?? known?.name ?? 'unbekannter Server', entries };
    });
  };
  const bySteamId = (steamId: string) => db.select().from(apiUsers).where(eq(apiUsers.steamId, steamId)).get();

  return {
    byId: (id) => db.select().from(apiUsers).where(eq(apiUsers.id, id)).get(),
    bySteamId,
    admit(steamId, via) {
      const t = now();
      db.insert(apiUsers).values({ steamId, admittedAt: t, lastSeen: t, admittedBy: via }).onConflictDoNothing().run();
      // Nacharbeit RCP-0053: ein früherer Haupt-Account (`revoked`) ist jetzt auf diesem Weg zugelassen
      db.update(apiUsers)
        .set({ admittedBy: via, admittedAt: t })
        .where(and(eq(apiUsers.steamId, steamId), eq(apiUsers.admittedBy, 'revoked')))
        .run();
      return bySteamId(steamId)!;
    },
    admitFirst(steamId) {
      const t = now();
      const done = db.transaction(
        (tx) => {
          if (tx.select({ id: apiUsers.id }).from(apiUsers).where(eq(apiUsers.operator, true)).get()) return false;
          tx.insert(apiUsers)
            .values({ steamId, admittedAt: t, lastSeen: t, admittedBy: 'first', operator: true })
            .onConflictDoUpdate({
              target: apiUsers.steamId,
              set: { admittedBy: 'first', admittedAt: t, operator: true },
            })
            .run();
          return true;
        },
        { behavior: 'immediate' },
      );
      return done ? bySteamId(steamId) : undefined;
    },
    seen(id) {
      db.update(apiUsers).set({ lastSeen: now() }).where(eq(apiUsers.id, id)).run();
    },
    devices,
    revokeDevice(userId, deviceId) {
      const device = devices(userId).find((d) => d.id === deviceId);
      if (!device) return undefined;
      db.update(apiTokens)
        .set({ revokedAt: now() })
        .where(and(eq(apiTokens.id, deviceId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
        .run();
      return device;
    },
    block(steamId) {
      const user = bySteamId(steamId);
      if (!user) return undefined;
      const t = now();
      const done = db.transaction((tx) => {
        if (user.blockedAt === null) tx.update(apiUsers).set({ blockedAt: t }).where(eq(apiUsers.id, user.id)).run();
        const revoked = tx
          .update(apiTokens)
          .set({ revokedAt: t })
          .where(and(eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)))
          .run();
        // RCP-0055: geteilte Türcodes sind Geheimnisse und werden gelöscht, nicht nur ausgeblendet
        return { devices: revoked.changes, codes: dropCodesOf(db, user.id) };
      });
      if (done.codes > 0) checkpointNow(db);
      return done;
    },
    setOperator(steamId, on, create = false) {
      const user = bySteamId(steamId);
      if (!user) {
        if (!on || !create) return 'missing';
        db.insert(apiUsers)
          .values({ steamId, admittedAt: now(), lastSeen: null, admittedBy: 'operator', operator: true })
          .onConflictDoNothing()
          .run();
        return 'changed';
      }
      const admittedBy = on && (user.admittedBy === 'main' || user.admittedBy === 'revoked') ? 'operator' : undefined;
      if (user.operator === on && !admittedBy) return 'unchanged';
      db.update(apiUsers)
        .set({ operator: on, ...(admittedBy && { admittedBy }) })
        .where(eq(apiUsers.id, user.id))
        .run();
      return 'changed';
    },
    unblock(steamId) {
      const done = db
        .update(apiUsers)
        .set({ blockedAt: null })
        .where(and(eq(apiUsers.steamId, steamId), isNotNull(apiUsers.blockedAt)))
        .run();
      return done.changes > 0;
    },
    list() {
      return db
        .select()
        .from(apiUsers)
        .orderBy(asc(apiUsers.id))
        .all()
        .map((u) => ({ ...u, devices: devices(u.id), trackers: trackersOf(u.id) }));
    },
  };
}

const USAGE = [
  'Aufruf:',
  '  node dist/main.js user list                listet die zugelassenen Steam-Accounts mit Art der Zulassung und Geräten',
  '  node dist/main.js user block <SteamID>     sperrt den Account und widerruft seine Geräte',
  '  node dist/main.js user unblock <SteamID>   hebt die Sperre auf (Geräte bleiben widerrufen)',
  '  node dist/main.js user operator <SteamID>  macht den Account zum Betreiber (darf den Server einrichten)',
  '  node dist/main.js user operator <SteamID> off   nimmt die Betreiber-Rolle',
  'Datenordner: RC_DATA_DIR',
].join('\n');

/** `user list`: Art der Zulassung (RCP-0060) */
const ADMITTED_LABEL: Record<string, string> = {
  team: 'Team',
  first: 'erster Nutzer',
  operator: 'Betreiber',
  main: 'Haupt-Account',
  code: 'Beitrittscode (früher)',
  revoked: 'früherer Haupt-Account (Zulassung nötig)',
};

const iso = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z'));
/** Gerätenamen sind Eingaben der App: in der Tabelle ohne Tabulator und Zeilenumbruch */
const cell = (text: string) => text.replace(/[\p{C}\s]+/gu, ' ').trim();

/** Kommandozeile `user list|block|unblock` gegen eine offene Datenbank; Exit-Code wie `runTokenCli` */
export function runUserCli(
  args: string[],
  store: UserStore,
  out: (line: string) => void,
  err: (line: string) => void,
): number {
  const [command, steamId, ...rest] = args;
  if (command === 'list' && steamId === undefined) {
    const rows = store.list();
    if (rows.length === 0) {
      err('keine Nutzer');
      return 0;
    }
    out(
      ['SteamID', 'zugelassen', 'zugelassen über', 'zuletzt gesehen', 'Status', 'Rolle', 'Geräte', 'Tracker'].join(
        '\t',
      ),
    );
    for (const u of rows) {
      const status = u.blockedAt === null ? 'aktiv' : `gesperrt ${iso(u.blockedAt)}`;
      const trackers = u.trackers.map((t) => `${cell(t.server)}: ${t.entries}`).join(', ') || '-';
      const names = u.devices.map((d) => cell(d.name)).join(', ');
      out(
        [
          u.steamId,
          iso(u.admittedAt),
          ADMITTED_LABEL[u.admittedBy] ?? u.admittedBy,
          iso(u.lastSeen),
          status,
          u.operator ? 'Betreiber' : 'Nutzer',
          `${u.devices.length}${names ? ` (${names})` : ''}`,
          trackers,
        ].join('\t'),
      );
    }
    return 0;
  }
  if ((command === 'block' || command === 'unblock') && steamId !== undefined && rest.length === 0) {
    if (!STEAM_ID_RE.test(steamId)) {
      err('SteamID: 17 Ziffern, beginnt mit 7656');
      return 2;
    }
    if (command === 'block') {
      const r = store.block(steamId);
      if (!r) {
        err('Kein Nutzer mit dieser SteamID');
        return 1;
      }
      err(
        `Nutzer gesperrt, ${r.devices} Gerät(e) widerrufen, ${r.codes} geteilte(r) Türcode(s) gelöscht; seine Einträge zählen nicht mehr für die Beobachtung und sind für andere unsichtbar`,
      );
      return 0;
    }
    if (!store.unblock(steamId)) {
      err('Kein gesperrter Nutzer mit dieser SteamID');
      return 1;
    }
    err('Sperre aufgehoben; frühere Geräte bleiben widerrufen, der Account bleibt zugelassen (neu anmelden)');
    return 0;
  }
  if (
    command === 'operator' &&
    steamId !== undefined &&
    (rest.length === 0 || (rest.length === 1 && rest[0] === 'off'))
  ) {
    if (!STEAM_ID_RE.test(steamId)) {
      err('SteamID: 17 Ziffern, beginnt mit 7656');
      return 2;
    }
    const on = rest.length === 0;
    // RCP-0057: ein noch nie angemeldeter Account darf vorab Betreiber werden (erste Einrichtung ohne Piscord)
    const r = store.setOperator(steamId, on, on);
    if (r === 'missing') {
      err('Kein Nutzer mit dieser SteamID');
      return 1;
    }
    err(
      on
        ? r === 'changed'
          ? 'Betreiber: der Account darf den Server einrichten (Rust+-Accounts koppeln, aktiven Server und Haupt-Account wählen) und ist zugelassen'
          : 'Der Account ist schon Betreiber'
        : r === 'changed'
          ? 'Betreiber-Rolle genommen; die Zulassung bleibt (sperren: user block)'
          : 'Der Account ist kein Betreiber',
    );
    return 0;
  }
  err(USAGE);
  return 2;
}

/** `node dist/main.js user …` gegen den Datenordner `RC_DATA_DIR` (Prüfungen wie `token …`) */
export function userCommand(
  args: string[],
  env: NodeJS.ProcessEnv,
  out: (line: string) => void,
  err: (line: string) => void,
  uid: number | undefined = process.getuid?.(),
): number {
  return withDataDb(env, err, uid, (db) => runUserCli(args, createUserStore(db), out, err));
}
