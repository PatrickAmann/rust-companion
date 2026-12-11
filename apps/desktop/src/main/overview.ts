// Live-Daten des aktiven Servers für die Übersicht: Serverinfo, Uhrzeit, Team, Geräteliste.
import { asc, eq } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { devices } from '@rust-companion/core/db/schema.js';
import { createGameTime, type GameTimeSample } from '@rust-companion/core/gametime.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';
import { gridLabel } from '@rust-companion/core/team.js';
import type { Overview, TeamMemberSummary } from '../shared/api.js';
import { plainLink, type LinkState } from './link.js';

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
    const placed = x !== 0 || y !== 0;
    const known = mapSize !== undefined && mapSize > 0 && placed;
    return {
      steamId,
      name: printable(String(m.name ?? ''), 60) || steamId,
      online: m.isOnline === true,
      alive: m.isAlive === true,
      leader: steamId !== '0' && steamId === leader,
      grid: known ? (gridLabel(x, y, mapSize) ?? null) : null,
      x: placed ? x : null,
      y: placed ? y : null,
      deathAt: num(m.deathTime) * 1000,
      spawnAt: num(m.spawnTime) * 1000,
    };
  });
}

export function createOverview(opts: {
  db: Db;
  servers: ServerLink;
  now: () => number;
  log: Log;
  /** Jeder neue Team-Stand (Abfrage oder Broadcast `teamChanged`) mit Server und Verbindung, zu denen er gehört */
  onTeam?: (relayId: string, connectionId: number, team: TeamMemberSummary[]) => void;
  /** Bestätigte Verbindung (siehe `link.ts`); ohne Angabe der Stand des Kerns */
  link?: LinkState;
  /** Jede Probe der Uhrzeit im Spiel (Regeln „Tag beginnt“/„Nacht beginnt“, RCP-0042) */
  onGameTime?: (s: GameTimeSample) => void;
}): {
  /** Liest fällige Werte neu (Info 60 s, Team 15 s, Zeit 30 s): die einzige Stelle, die `getTeamInfo` regelmäßig fragt */
  read(): Promise<Overview>;
  /** Broadcast der Verbindung zum aktiven Server (nur `teamChanged`) */
  broadcast(b: Record<string, unknown>): void;
  /** Antwort auf `!time` (eine eigene Abfrage) */
  time(): Promise<string>;
  /** Stammt die Serverinfo aus der bestehenden Verbindung? (Nach einem Wipe meldet erst die neue Verbindung ihn.) */
  infoCurrent(): boolean;
  /** Serverinfo des Servers, wenn sie aus der bestehenden Verbindung stammt (ohne Abfrage) */
  currentInfo(relayId: string): Info | undefined;
  /** Zeitpunkt der Anfrage, deren Antwort `currentInfo` gerade liefert (Verfall der Türcodes, RCP-0045) */
  currentInfoAskedAt(relayId: string): number | undefined;
  /** Letzter Team-Stand des Servers, wenn er nicht älter als `maxAge` ist */
  team(relayId: string, maxAge: number): TeamMemberSummary[] | undefined;
} {
  const { db, servers, now, log, onTeam } = opts;
  const link = opts.link ?? plainLink(servers);
  const gameTime = createGameTime({ db, servers, now, log, onSample: opts.onGameTime });
  /** Stand je Verbindung: ein Wechsel des Servers oder eine neue Verbindung beginnt von vorn */
  let key: string | undefined;
  /** `conn`: Verbindung, über die die Serverinfo kam; `askedAt`: Zeitpunkt der Anfrage */
  let info: { at: number; askedAt: number; value: Info | null; conn: number | undefined } | undefined;
  /** Verbindung, für die die Serverinfo zuletzt angefragt wurde: eine neue Verbindung fragt sofort neu (Wipe) */
  let infoConn: number | undefined;
  let team: { at: number; value: TeamMemberSummary[] | null } | undefined;
  let time: { at: number; value: string | null } | undefined;
  let running: Promise<void> | undefined;
  /** Zeitpunkt des letzten Versuchs je Abfrage: auch eine gescheiterte Abfrage wird erst nach ihrem Takt wiederholt */
  let asked: { info?: number; team?: number; time?: number } = {};

  function setTeam(relayId: string, raw: unknown): void {
    const value = parseTeam(raw, info?.value?.mapSize);
    team = { at: now(), value };
    const connectionId = servers.connectionId();
    if (value && connectionId !== undefined && servers.active()?.relayId === relayId) {
      try {
        onTeam?.(relayId, connectionId, value);
      } catch (e) {
        log('app', `Team-Ereignisse fehlgeschlagen: ${String(e)}`);
      }
    }
  }

  async function refresh(relayId: string): Promise<void> {
    const tries = asked;
    /** fällig? Dann gilt der Versuch ab jetzt */
    const due = (what: 'info' | 'team' | 'time', maxAge: number) => {
      const last = tries[what];
      if (last !== undefined && now() - last < maxAge) return false;
      tries[what] = now();
      return true;
    };
    const same = () => key === relayId;
    const jobs: Promise<void>[] = [];
    if (due('info', INFO_MS)) {
      const conn = servers.connectionId();
      const askedAt = now();
      jobs.push(
        servers.request({ getInfo: {} }).then((res) => {
          if (same()) info = { at: now(), askedAt, value: parseInfo(res.info), conn };
        }),
      );
    }
    if (due('time', TIME_MS)) {
      jobs.push(
        gameTime.command().then((text) => {
          // `command` meldet Fehler als Text „Keine Zeit: …“
          if (same()) time = { at: now(), value: text.startsWith('Keine Zeit') ? null : printable(text, 80) || null };
        }),
      );
    }
    await Promise.all(jobs.map((j) => j.catch((e: unknown) => log('app', `Übersicht: ${String(e)}`))));
    // nach der Serverinfo, denn das Planquadrat braucht die Kartengröße
    if (same() && due('team', TEAM_MS)) {
      await servers.request({ getTeamInfo: {} }).then(
        (res) => {
          if (same()) setTeam(relayId, res.teamInfo);
        },
        (e: unknown) => log('app', `Übersicht: ${String(e)}`),
      );
    }
  }

  return {
    time: () => gameTime.command(),
    infoCurrent: () => !!info?.value && info.conn !== undefined && info.conn === servers.connectionId(),
    currentInfo: (relayId) =>
      key === relayId && info?.value && info.conn !== undefined && info.conn === servers.connectionId()
        ? info.value
        : undefined,
    currentInfoAskedAt: (relayId) =>
      key === relayId && info?.value && info.conn !== undefined && info.conn === servers.connectionId()
        ? info.askedAt
        : undefined,
    team: (relayId, maxAge) => (key === relayId && team?.value && now() - team.at <= maxAge ? team.value : undefined),
    broadcast(b) {
      const raw = (b.teamChanged as { teamInfo?: unknown } | undefined)?.teamInfo;
      const active = servers.active();
      // nur für den Server, dessen Stand die Übersicht gerade führt
      if (raw && active && key === active.relayId && link.connected()) setTeam(active.relayId, raw);
    },
    async read() {
      const active = servers.active();
      const connected = link.connected();
      const connection = { connected, text: link.text() };
      if (!active) {
        key = info = team = time = undefined;
        asked = {};
        return { server: null, connection, at: null, info: null, time: null, team: null, devices: [] };
      }
      if (key !== active.relayId) {
        key = active.relayId;
        info = team = time = undefined;
        asked = {};
      }
      if (connected) {
        const conn = servers.connectionId();
        if (conn !== infoConn) {
          infoConn = conn;
          delete asked.info;
        }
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
