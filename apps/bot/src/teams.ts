// Team-Meldungen und Team-Beziehung (RCP-0052). Je Nutzer und Rust-Server gilt nur die letzte Meldung
// (`api_team_reports`). SteamIDs der gemeldeten Mitglieder stehen dort nur als HMAC-SHA-256 mit dem Schlüssel des
// Servers (`team.key` im Datenordner): wer gemeldet wurde, lässt sich nur mit einer bekannten SteamID prüfen, also
// für angemeldete Nutzer (auch für solche, die sich erst später anmelden). Namen fremder Mitglieder speichert der
// Server nicht, nur den eigenen Namen des Meldenden.
//
// Team-Beziehung: U und V auf Rust-Server R genau dann, wenn die letzte Meldung von U für R V enthält und die letzte
// Meldung von V für R U enthält und beide jünger als 30 Tage sind. Der Haupt-Account des Bots ist ein Teilnehmer
// wie ein Nutzer; seine „Meldung“ ist der Team-Stand des Kerns (`App.team`), höchstens 2 min alt.
// RCP-0053: Der Haupt-Account ist ein Nutzer (`api_users`, ohne Beitrittscode angelegt vom Kern). Für ihn selbst gilt
// der Team-Stand des Bots als seine Meldung, wenn er keine eigene gültige für diesen Server hat; als Teammitglied
// anderer trägt er seine Nutzer-ID (seine Einträge sind dann für sie sichtbar).
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { apiTeamReports, apiUsers } from '@rust-companion/core/db/schema.js';

const DAY = 24 * 3_600_000;
/** Meldungen gelten so lange */
export const TEAM_VALID_MS = 30 * DAY;
/** Stand des Bots gilt so lange (Takt 15 s; überbrückt einen Verbindungsabbruch samt Wiederverbinden nach 60 s) */
export const BOT_STAND_MAX_MS = 2 * 60_000;
export const TEAM_MEMBERS_MAX = 64;
/** gespeicherte Meldungen je Nutzer (Rust-Server); darüber fällt die älteste weg */
export const TEAM_SERVERS_MAX = 50;
const KEY_BYTES = 32;

/** Stand des Bots: Team des Haupt-Accounts auf dem aktiven Server (aus `App.team.current()`) */
export interface BotStand {
  relayId: string;
  serverName: string;
  /** SteamID des Haupt-Accounts */
  steamId: string;
  at: number;
  leader: string;
  members: { steamId: string; name: string }[];
}

/** Ein Teilnehmer, mit dem gerade eine Team-Beziehung besteht */
export interface Teammate {
  /** Nutzer am Companion-Server; `null`: nur der Haupt-Account des Bots ohne Nutzer-Zeile (vor RCP-0053) */
  userId: number | null;
  steamId: string;
  /** Name im Spiel aus der Meldung des Mitglieds selbst (beim Bot aus dessen Team-Stand) */
  name: string;
  /** zuletzt gesehen: Gerät benutzt oder gemeldet; beim Bot der Zeitpunkt seines Stands */
  lastSeen: number;
  /** ist der Haupt-Account des Bots */
  bot: boolean;
  /** Leader laut eigener Meldung */
  leader: boolean;
}

export interface TeamReportInput {
  relayId: string;
  serverName: string;
  members: { steamId: string; name: string }[];
  /** SteamID des Leaders; `null`: keiner */
  leader: string | null;
}

export interface OwnReport {
  relayId: string;
  serverName: string;
  reportedAt: number;
  /** Zahl der gemeldeten Mitglieder (samt sich selbst) */
  members: number;
  /** jünger als 30 Tage */
  valid: boolean;
}

export interface Teams {
  /** Speichert die Meldung als letzte des Nutzers für diesen Server; `wrong_account`, wenn er selbst fehlt */
  report(userId: number, steamId: string, input: TeamReportInput): 'stored' | 'wrong_account';
  /** eigene letzte Meldung für einen Server */
  own(userId: number, relayId: string): OwnReport | undefined;
  /** eigene letzte Meldungen aller Server, jüngste zuerst */
  ownAll(userId: number): OwnReport[];
  /**
   * Teilnehmer, mit denen der Nutzer auf dem Rust-Server gerade in einer Team-Beziehung steht (ohne ihn selbst; ein
   * gesperrter Nutzer hat keine und ist keiner). Schnittstelle für RCP-0053 bis RCP-0055.
   */
  teammates(userId: number, relayId: string): Teammate[];
  /** Steht der Nutzer auf dem aktiven Server des Bots in einer Team-Beziehung mit dessen Haupt-Account (oder ist er es)? */
  withBot(userId: number): boolean;
  /** Stand des Bots, wenn er höchstens 2 min alt ist */
  botStand(): BotStand | undefined;
}

/**
 * Schlüssel für die HMACs der Team-Meldungen: `team.key` im Datenordner (32 Zufallsbytes, 0600), beim ersten Mal
 * angelegt. Nie im Log, nie in einer Antwort. Wer ihn löscht, macht alle gespeicherten Meldungen wertlos (die Apps
 * melden binnen 15 min neu).
 */
export function loadTeamKey(dataDir: string): Buffer {
  return loadTeamKeyFile(path.join(dataDir, 'team.key'));
}

/** Wie `loadTeamKey`, mit eigenem Pfad (`RC_API_TEAM_KEY_FILE`); der Ordner muss bestehen */
export function loadTeamKeyFile(file: string): Buffer {
  try {
    writeFileSync(file, randomBytes(KEY_BYTES), { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'EEXIST') throw e;
  }
  chmodSync(file, 0o600);
  const key = readFileSync(file);
  if (key.length !== KEY_BYTES) throw new Error(`team.key hat nicht ${KEY_BYTES} Byte`);
  return key;
}

export function createTeams(opts: {
  db: Db;
  key: Buffer;
  now?: () => number;
  /** Team-Stand des Haupt-Accounts des Bots; ohne Rust+-Account `undefined` */
  bot?: () => BotStand | undefined;
}): Teams {
  const { db, key } = opts;
  const now = opts.now ?? Date.now;
  const hash = (steamId: string) => createHmac('sha256', key).update(steamId, 'utf8').digest('hex');
  const fresh = (reportedAt: number) => now() - reportedAt < TEAM_VALID_MS;

  const reportOf = (userId: number, relayId: string) =>
    db
      .select()
      .from(apiTeamReports)
      .where(and(eq(apiTeamReports.userId, userId), eq(apiTeamReports.relayId, relayId)))
      .get();
  const activeUser = (userId: number) =>
    db
      .select()
      .from(apiUsers)
      .where(and(eq(apiUsers.id, userId), isNull(apiUsers.blockedAt)))
      .get();
  const own = (row: typeof apiTeamReports.$inferSelect): OwnReport => ({
    relayId: row.relayId,
    serverName: row.serverName,
    reportedAt: row.reportedAt,
    members: row.members.length,
    valid: fresh(row.reportedAt),
  });

  function botStand(): BotStand | undefined {
    const stand = opts.bot?.();
    if (!stand) return undefined;
    const age = now() - stand.at;
    return age >= 0 && age <= BOT_STAND_MAX_MS ? stand : undefined;
  }

  /** Meldung des Bots enthält den Nutzer, und die gültige Meldung des Nutzers für denselben Server enthält den Bot */
  function botMutual(user: { id: number; steamId: string }, relayId: string, stand: BotStand | undefined): boolean {
    if (!stand || stand.relayId !== relayId) return false;
    if (!stand.members.some((m) => m.steamId === user.steamId)) return false;
    const mine = reportOf(user.id, relayId);
    return mine !== undefined && fresh(mine.reportedAt) && mine.members.includes(hash(stand.steamId));
  }

  return {
    report(userId, steamId, input) {
      if (!input.members.some((m) => m.steamId === steamId)) return 'wrong_account';
      const self = input.members.find((m) => m.steamId === steamId)!;
      const values = {
        serverName: input.serverName,
        reportedAt: now(),
        members: input.members.map((m) => hash(m.steamId)),
        leader: input.leader === null ? null : hash(input.leader),
        selfName: self.name,
      };
      db.insert(apiTeamReports)
        .values({ userId, relayId: input.relayId, ...values })
        .onConflictDoUpdate({ target: [apiTeamReports.userId, apiTeamReports.relayId], set: values })
        .run();
      const all = db
        .select({ id: apiTeamReports.id, reportedAt: apiTeamReports.reportedAt })
        .from(apiTeamReports)
        .where(eq(apiTeamReports.userId, userId))
        .all()
        .sort((a, b) => b.reportedAt - a.reportedAt || b.id - a.id);
      for (const old of all.slice(TEAM_SERVERS_MAX))
        db.delete(apiTeamReports).where(eq(apiTeamReports.id, old.id)).run();
      return 'stored';
    },

    own(userId, relayId) {
      const row = reportOf(userId, relayId);
      return row && own(row);
    },

    ownAll(userId) {
      return db
        .select()
        .from(apiTeamReports)
        .where(eq(apiTeamReports.userId, userId))
        .all()
        .sort((a, b) => b.reportedAt - a.reportedAt)
        .map(own);
    },

    teammates(userId, relayId) {
      const me = activeUser(userId);
      if (!me) return [];
      const stand = botStand();
      const mine = reportOf(userId, relayId);
      const mineValid = mine !== undefined && fresh(mine.reportedAt);
      // RCP-0053: der Haupt-Account selbst; ohne eigene gültige Meldung gilt der Team-Stand des Bots
      const asBot = stand !== undefined && stand.steamId === me.steamId && stand.relayId === relayId && !mineValid;
      if (!mineValid && !asBot) return [];
      const inMine = (steamId: string) =>
        asBot ? stand.members.some((m) => m.steamId === steamId) : mine!.members.includes(hash(steamId));
      const isLeader = (steamId: string) => (asBot ? stand.leader === steamId : mine!.leader === hash(steamId));
      const myHash = hash(me.steamId);
      const result: Teammate[] = [];
      const others = db
        .select({ report: apiTeamReports, user: apiUsers })
        .from(apiTeamReports)
        .innerJoin(apiUsers, eq(apiUsers.id, apiTeamReports.userId))
        .where(and(eq(apiTeamReports.relayId, relayId), ne(apiTeamReports.userId, userId), isNull(apiUsers.blockedAt)))
        .all();
      for (const { report, user } of others) {
        if (!fresh(report.reportedAt)) continue;
        if (!inMine(user.steamId) || !report.members.includes(myHash)) continue;
        result.push({
          userId: user.id,
          steamId: user.steamId,
          name: report.selfName,
          lastSeen: Math.max(user.lastSeen ?? 0, report.reportedAt),
          bot: false,
          leader: isLeader(user.steamId),
        });
      }
      if (!asBot && stand && stand.steamId !== me.steamId && botMutual(me, relayId, stand)) {
        const known = result.find((t) => t.steamId === stand.steamId);
        if (known) known.bot = true;
        else {
          // RCP-0053: der Haupt-Account hat eine Nutzer-Zeile (seine Einträge), sofern er nicht gesperrt ist
          const botUser = db
            .select()
            .from(apiUsers)
            .where(and(eq(apiUsers.steamId, stand.steamId), isNull(apiUsers.blockedAt)))
            .get();
          result.push({
            userId: botUser?.id ?? null,
            steamId: stand.steamId,
            name: stand.members.find((m) => m.steamId === stand.steamId)?.name ?? '',
            lastSeen: stand.at,
            bot: true,
            leader: mine!.leader === hash(stand.steamId),
          });
        }
      }
      return result.sort((a, b) => a.name.localeCompare(b.name) || a.steamId.localeCompare(b.steamId));
    },

    withBot(userId) {
      const me = activeUser(userId);
      const stand = botStand();
      if (!me || !stand) return false;
      if (me.steamId === stand.steamId) return true;
      return botMutual(me, stand.relayId, stand);
    },

    botStand,
  };
}
