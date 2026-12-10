// Live-Daten des aktiven Servers für die Übersicht: Serverinfo, Uhrzeit, Team, Geräteliste.
import { asc, eq } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { devices } from '@rust-companion/core/db/schema.js';
import { createGameTime } from '@rust-companion/core/gametime.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';
import { gridLabel } from '@rust-companion/core/team.js';
import type { Overview, TeamMemberSummary } from '../shared/api.js';

/** Höchstalter der Daten, bevor `read` neu fragt (wie die Takte des Bots) */
export const INFO_MS = 60_000;
export const TEAM_MS = 15_000;
export const TIME_MS = 30_000;

type Info = NonNullable<Overview['info']>;

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export function parseInfo(raw: unknown): Info | null {
  if (!raw || typeof raw !== 'object') return null;
  const i = raw as Record<string, unknown>;
  return {
    players: num(i.players),
    maxPlayers: num(i.maxPlayers),
    queued: num(i.queuedPlayers),
    mapSize: num(i.mapSize),
    seed: num(i.seed),
    wipeAt: num(i.wipeTime) * 1000,
  };
}

export function parseTeam(raw: unknown, mapSize: number | undefined): TeamMemberSummary[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as { leaderSteamId?: unknown; members?: unknown };
  const leader = String(t.leaderSteamId ?? '0');
  const members = Array.isArray(t.members) ? (t.members as Record<string, unknown>[]) : [];
  return members.map((m) => {
    const steamId = String(m.steamId ?? '');
    const x = num(m.x);
    const y = num(m.y);
    const known = mapSize !== undefined && mapSize > 0 && (x !== 0 || y !== 0);
    return {
      steamId,
      name: printable(String(m.name ?? ''), 60) || steamId,
      online: m.isOnline === true,
      alive: m.isAlive === true,
      leader: steamId !== '0' && steamId === leader,
      grid: known ? (gridLabel(x, y, mapSize) ?? null) : null,
    };
  });
}

export function createOverview(opts: { db: Db; servers: ServerLink; now: () => number; log: Log }): {
  read(): Promise<Overview>;
  /** Nimmt eine Zeitprobe für „bis Tag/Nacht“, auch wenn die Übersicht nicht offen ist */
  tick(): void;
} {
  const { db, servers, now, log } = opts;
  const gameTime = createGameTime({ db, servers, now, log });
  /** Stand je Verbindung: ein Wechsel des Servers oder eine neue Verbindung beginnt von vorn */
  let key: string | undefined;
  let info: { at: number; value: Info | null } | undefined;
  let team: { at: number; value: TeamMemberSummary[] | null } | undefined;
  let time: { at: number; value: string | null } | undefined;
  let running: Promise<void> | undefined;

  async function refresh(relayId: string): Promise<void> {
    const t = now();
    const stale = (entry: { at: number } | undefined, maxAge: number) => !entry || t - entry.at >= maxAge;
    const same = () => key === relayId;
    const jobs: Promise<void>[] = [];
    if (stale(info, INFO_MS)) {
      jobs.push(
        servers.request({ getInfo: {} }).then((res) => {
          if (same()) info = { at: now(), value: parseInfo(res.info) };
        }),
      );
    }
    if (stale(time, TIME_MS)) {
      jobs.push(
        gameTime.command().then((text) => {
          // `command` meldet Fehler als Text „Keine Zeit: …“
          if (same()) time = { at: now(), value: text.startsWith('Keine Zeit') ? null : printable(text, 80) || null };
        }),
      );
    }
    await Promise.all(jobs.map((j) => j.catch((e: unknown) => log('app', `Übersicht: ${String(e)}`))));
    // nach der Serverinfo, denn das Planquadrat braucht die Kartengröße
    if (same() && stale(team, TEAM_MS)) {
      await servers.request({ getTeamInfo: {} }).then(
        (res) => {
          if (same()) team = { at: now(), value: parseTeam(res.teamInfo, info?.value?.mapSize) };
        },
        (e: unknown) => log('app', `Übersicht: ${String(e)}`),
      );
    }
  }

  return {
    tick() {
      if (servers.connected()) void gameTime.tick();
    },
    async read() {
      const active = servers.active();
      const connected = servers.connected();
      const connection = { connected, text: connected ? 'verbunden' : servers.reason() };
      if (!active) {
        key = info = team = time = undefined;
        return { server: null, connection, at: null, info: null, time: null, team: null, devices: [] };
      }
      if (key !== active.relayId) {
        key = active.relayId;
        info = team = time = undefined;
      }
      if (connected) {
        // gleichzeitige Aufrufe teilen sich eine Abfrage
        running ??= refresh(active.relayId).finally(() => (running = undefined));
        await running;
      }
      const stamps = [info?.at, team?.at, time?.at].filter((v): v is number => v !== undefined);
      return {
        server: active.name,
        connection,
        at: stamps.length ? Math.max(...stamps) : null,
        info: info?.value ?? null,
        time: time?.value ?? null,
        team: team?.value ?? null,
        devices: db
          .select()
          .from(devices)
          .where(eq(devices.relayId, active.relayId))
          .orderBy(asc(devices.entityId))
          .all()
          .map((d) => ({ name: printable(d.alias ?? d.name, 60), type: d.type })),
      };
    },
  };
}
