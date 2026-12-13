// Team: Ereignisse im Kanal `team` und Live-Karte „Team“ (bzw. Text) im Kanal `info`.
import { and, eq } from 'drizzle-orm';
import { cardModes, fitCards } from './cards.js';
import type { CardField, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { accounts, rustState } from './db/schema.js';
import type { Log } from './log.js';
import { neutral } from './rustplus/ports.js';
import type { ServerLink } from './servers.js';

const STATE_KEY = 'teamMessage';
const REFRESH_MS = 5 * 60_000;
const CELL_METERS = 146.3;

interface Member {
  steamId: string;
  name: string;
  x: number;
  y: number;
  online: boolean;
  alive: boolean;
  spawnTime: number;
  deathTime: number;
  /** Zeitpunkt (ms), zu dem der Bot den letzten Wechsel online/offline gesehen hat */
  since?: number;
}

interface Snapshot {
  relayId: string;
  /** Zeitpunkt des Stands (ms) */
  at: number;
  leader: string;
  members: Member[];
  /** SteamID des Accounts der Verbindung, über die der Stand kam (RCP-0052) */
  steamId?: string;
}

interface Stored {
  channelId: number;
  messageId: number;
  relayId: string;
  /** Fehlt bei alten Einträgen: Darstellung unbekannt */
  cards?: boolean;
}

export interface Team {
  /** Siehe `App.teamTick`; Ticks und Broadcasts laufen nacheinander */
  tick(): Promise<void>;
  /** Verarbeitet einen Broadcast der Verbindung zum aktiven Server (nur `teamChanged`) */
  broadcast(b: Record<string, unknown>): void;
  /** Neue Verbindung: die gemerkte Kartengröße gilt nicht mehr (Wipe) */
  connected(): void;
  /** Der aktive Server wurde gewechselt: der gemerkte Stand gilt nicht mehr */
  switched(): void;
  /**
   * Letzter übernommener Stand (RCP-0052, nur lesend): Server, Zeitpunkt, Leader und Mitglieder mit SteamID und
   * Namen; `undefined` ohne Stand. Ändert nichts am Verhalten des Moduls.
   */
  current(): TeamStand | undefined;
}

/** Stand des Teams aus `getTeamInfo` bzw. `teamChanged` (RCP-0052) */
export interface TeamStand {
  relayId: string;
  /** Zeitpunkt des Stands (ms) */
  at: number;
  leader: string;
  members: { steamId: string; name: string }[];
  /** SteamID des Accounts der Verbindung, über die der Stand kam; `undefined`, wenn unbekannt */
  steamId: string | undefined;
}

/** Planquadrat wie auf der Karte im Spiel („K14“); `undefined` außerhalb der Karte */
export function gridLabel(x: number, y: number, mapSize: number): string | undefined {
  const n = Math.floor(mapSize / CELL_METERS);
  if (!Number.isFinite(mapSize) || n < 1 || !(x >= 0 && x < mapSize) || !(y >= 0 && y < mapSize)) return undefined;
  const cell = mapSize / n;
  const row = Math.floor((mapSize - y) / cell);
  let letters = '';
  for (let k = Math.floor(x / cell) + 1; k > 0; k = Math.floor(k / 26)) {
    k -= 1;
    letters = String.fromCharCode(65 + (k % 26)) + letters;
  }
  return `${letters}${row}`;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export function createTeam(opts: {
  db: Db;
  chat: ChatPort;
  servers: ServerLink;
  channelFor: (role: 'info' | 'team') => number | undefined;
  formatDuration: (ms: number) => string;
  now: () => number;
  timeZone: string;
  log: Log;
}): Team {
  const { db, chat, servers, channelFor, formatDuration, now, timeZone, log } = opts;
  const clock = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const hhmm = (ms: number) => clock.format(ms);

  let snap: Snapshot | undefined;
  /** zählt Serverwechsel */
  let epoch = 0;
  const mapSizes = new Map<string, number>();
  let lastKey: string | undefined;
  let lastEditAt = 0;
  let queue: Promise<void> = Promise.resolve();

  async function mapSize(relayId: string): Promise<number | undefined> {
    const known = mapSizes.get(relayId);
    if (known !== undefined) return known;
    try {
      const res = await servers.request({ getInfo: {} });
      const size = Number((res.info as { mapSize?: unknown } | undefined)?.mapSize);
      if (!Number.isFinite(size) || size <= 0) return undefined;
      mapSizes.set(relayId, size);
      return size;
    } catch (e) {
      log('team', `getInfo fehlgeschlagen: ${String(e)}`);
      return undefined;
    }
  }

  function parse(raw: unknown): { leader: string; members: Member[] } | undefined {
    const info = raw as { leaderSteamId?: unknown; members?: unknown } | undefined;
    if (!info || !Array.isArray(info.members)) return undefined;
    const members = info.members.map((m: Record<string, unknown>): Member => ({
      steamId: String(m.steamId ?? ''),
      name: String(m.name ?? ''),
      x: num(m.x),
      y: num(m.y),
      online: m.isOnline === true,
      alive: m.isAlive === true,
      spawnTime: num(m.spawnTime),
      deathTime: num(m.deathTime),
    }));
    return { leader: String(info.leaderSteamId ?? '0'), members };
  }

  /** Ereigniszeilen gegenüber dem vorigen Stand; setzt `since` der neuen Mitglieder */
  async function events(prev: Snapshot, members: Member[], leader: string, at: number): Promise<string[]> {
    const time = hhmm(at);
    const line = (text: string) => `${time} ${text}`;
    const name = (n: string) => neutral(n, 50);
    const before = new Map(prev.members.map((m) => [m.steamId, m]));
    const lines: string[] = [];
    for (const m of members) if (!before.has(m.steamId)) lines.push(line(`${name(m.name)} ist dem Team beigetreten`));
    for (const m of prev.members) {
      if (!members.some((n) => n.steamId === m.steamId)) lines.push(line(`${name(m.name)} hat das Team verlassen`));
    }
    for (const m of members) {
      const old = before.get(m.steamId);
      if (!old) continue;
      if (m.name !== old.name) lines.push(line(`${name(old.name)} heißt jetzt ${name(m.name)}`));
      if (m.online !== old.online) {
        m.since = at;
        if (m.online) lines.push(line(`${name(m.name)} ist online`));
        else {
          const known = old.since !== undefined ? ` (war ${formatDuration(at - old.since)} online)` : '';
          lines.push(line(`${name(m.name)} ist offline${known}`));
        }
      } else m.since = old.since;
      if ((old.alive && !m.alive) || m.deathTime > old.deathTime) {
        const pos = (m.x === 0 && m.y === 0) || m.alive ? old : m;
        const size = await mapSize(prev.relayId);
        const grid = size === undefined || (pos.x === 0 && pos.y === 0) ? undefined : gridLabel(pos.x, pos.y, size);
        lines.push(line(`${name(m.name)} ist gestorben (${grid ?? 'Position unbekannt'})`));
      }
      if ((!old.alive && m.alive) || (m.alive && m.spawnTime > old.spawnTime)) {
        lines.push(line(`${name(m.name)} ist respawnt`));
      }
    }
    const newLeader = members.find((m) => m.steamId === leader);
    if (leader !== prev.leader && newLeader) lines.push(line(`${name(newLeader.name)} ist jetzt Teamleader`));
    return lines;
  }

  /** Übernimmt einen Stand; meldet Änderungen gegenüber dem vorigen Stand desselben Servers */
  /**
   * `asked`: SteamID der Verbindung beim Absenden der Anfrage bzw. beim Eintreffen des Broadcasts (RCP-0052). Hat sie
   * sich bis zum Übernehmen geändert (Wechsel des Haupt-Accounts), bleibt der Stand ohne SteamID: kein Mischstand.
   */
  async function process(relayId: string, raw: unknown, asked: string | undefined): Promise<void> {
    const parsed = parse(raw);
    if (!parsed) return;
    const at = now();
    const prev = snap;
    const started = epoch;
    const lines = prev ? await events(prev, parsed.members, parsed.leader, at) : [];
    // Ein Serverwechsel während der Auswertung macht das Ergebnis hinfällig
    if (epoch !== started) return;
    const steamId = servers.playerId() === asked ? asked : undefined;
    snap = { relayId, at, leader: parsed.leader, members: parsed.members, steamId };
    const channelId = channelFor('team');
    if (lines.length === 0 || channelId === undefined) return;
    try {
      await chat.send(channelId, lines.join('\n'));
    } catch (e) {
      log('team', `Senden fehlgeschlagen: ${String(e)}`);
    }
  }

  const readStored = (): Stored | undefined => {
    const raw = db.select().from(rustState).where(eq(rustState.key, STATE_KEY)).get()?.value;
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as Stored;
    } catch {
      return undefined;
    }
  };
  const store = (value: Stored) =>
    db
      .insert(rustState)
      .values({ key: STATE_KEY, value: JSON.stringify(value) })
      .onConflictDoUpdate({ target: rustState.key, set: { value: JSON.stringify(value) } })
      .run();
  const paired = (steamId: string) =>
    db
      .select()
      .from(accounts)
      .where(and(eq(accounts.steamId, steamId), eq(accounts.status, 'active')))
      .get() !== undefined;

  async function updateCard(why: string | undefined): Promise<void> {
    const channelId = channelFor('info');
    const server = servers.active();
    if (channelId === undefined || !server) return;
    const stand = snap?.relayId === server.relayId ? snap : undefined;

    const members = stand?.members ?? [];
    const title = stand ? `Team: ${members.filter((m) => m.online).length} von ${members.length} online` : 'Team';
    const fields: CardField[] = members.map((m) => {
      const since = m.since === undefined ? '' : ` seit ${hhmm(m.since)}`;
      const name = neutral(m.name, 50);
      return {
        name: m.steamId === stand?.leader ? `${name} (Leader)` : name,
        value: `${m.online ? 'online' : 'offline'}${since} · ${m.alive ? 'lebt' : 'tot'} · ${paired(m.steamId) ? 'gekoppelt' : 'nicht gekoppelt'}`,
      };
    });
    if (why !== undefined) fields.push({ name: 'Rust+', value: neutral(why, 200) });
    const footer =
      why === undefined
        ? `Aktualisiert ${hhmm(now())}`
        : stand
          ? `Letzter Stand ${hhmm(stand.at)}`
          : 'Letzter Stand: keiner';

    const cards = cardModes(chat).cards;
    const content = cards ? '' : [title, ...fields.map((f) => `${f.name}: ${f.value}`), footer].join('\n');
    const extra = cards
      ? { cards: fitCards([{ title, fields, footer, tone: why === undefined ? 'info' : 'warning' }]) }
      : undefined;
    // Inhalt ohne Fußzeile: nur eine Änderung daran (oder 5 min Stillstand) löst eine Bearbeitung aus
    const key = JSON.stringify([channelId, cards, title, fields]);

    const stored = readStored();
    const sameMessage = stored?.channelId === channelId && stored.cards === cards;
    if (stored && sameMessage && key === lastKey && now() - lastEditAt < REFRESH_MS) return;
    if (stored && sameMessage) {
      try {
        await chat.edit(stored.messageId, content, extra);
        if (stored.relayId !== server.relayId) store({ ...stored, relayId: server.relayId });
        lastKey = key;
        lastEditAt = now();
        return;
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        if (code !== 'NOT_FOUND' && code !== 'FORBIDDEN') throw e;
        log('team', `Nachricht fehlt, sende neu: ${String(e)}`);
      }
    }
    const messageId = await chat.send(channelId, content, extra);
    store({ channelId, messageId, relayId: server.relayId, cards });
    lastKey = key;
    lastEditAt = now();
  }

  /** Ein Wechsel des aktiven Servers verwirft den Stand, auch beim Zurückwechseln */
  const dropForeign = (relayId: string) => {
    if (snap && snap.relayId !== relayId) snap = undefined;
  };

  async function run(): Promise<void> {
    const server = servers.active();
    if (!server) return;
    dropForeign(server.relayId);
    let why: string | undefined;
    if (servers.connected()) {
      let teamInfo: unknown;
      const asked = servers.playerId();
      try {
        teamInfo = (await servers.request({ getTeamInfo: {} })).teamInfo;
      } catch (e) {
        log('team', `getTeamInfo fehlgeschlagen: ${String(e)}`);
      }
      // Der Server kann während der Abfrage gewechselt haben: dann kommt der nächste Tick
      if (servers.active()?.relayId !== server.relayId) return;
      if (teamInfo) await process(server.relayId, teamInfo, asked);
      else why = 'Server antwortet nicht';
    } else {
      why =
        servers
          .statusLines()
          .find((l) => l.startsWith('Rust+: '))
          ?.slice('Rust+: '.length) ?? 'nicht verbunden';
    }
    if (servers.active()?.relayId !== server.relayId) return;
    await updateCard(why);
  }

  return {
    current: () =>
      snap && {
        relayId: snap.relayId,
        at: snap.at,
        leader: snap.leader,
        members: snap.members.map((m) => ({ steamId: m.steamId, name: m.name })),
        steamId: snap.steamId,
      },
    connected: () => mapSizes.clear(),
    switched() {
      epoch += 1;
      snap = undefined;
    },
    tick() {
      const result = queue.then(run);
      queue = result.catch(() => {});
      return result;
    },
    broadcast(b) {
      const teamInfo = (b.teamChanged as { teamInfo?: unknown } | undefined)?.teamInfo;
      const relayId = servers.active()?.relayId;
      const asked = servers.playerId();
      if (!teamInfo || !relayId) return;
      queue = queue
        .then(async () => {
          // Gehört zu dem Server, der beim Eintreffen aktiv war
          if (servers.active()?.relayId !== relayId) return;
          dropForeign(relayId);
          await process(relayId, teamInfo, asked);
          await updateCard(undefined);
        })
        .catch((e: unknown) => log('team', `Broadcast fehlgeschlagen: ${String(e)}`));
    },
  };
}
