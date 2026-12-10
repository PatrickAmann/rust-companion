// Events: Cargo Ship, Patrol Helicopter, Chinook und Oil-Rig-Kisten aus den Kartenmarkern im Kanal `events`.
import { eq } from 'drizzle-orm';
import { cardModes, fitCards } from './cards.js';
import type { CardField, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { rustState } from './db/schema.js';
import type { Log } from './log.js';
import type { ServerLink } from './servers.js';
import { neutral } from './rustplus/ports.js';
import { gridLabel } from './team.js';

const SHOT_RADIUS_M = 500;
const RIG_RADIUS_M = 200;
const RIGS: Record<string, string> = { large_oil_rig: 'Large Oil Rig', oil_rig_small: 'Small Oil Rig' };
const STATE_SEEN = 'eventsSeen';
const STATE_MESSAGE = 'eventsMessage';
const NOTE = 'Zeigt nur, was der Server an Rust+ meldet.';
const KINDS = [
  { key: 'cargo', name: 'Cargo Ship' },
  { key: 'heli', name: 'Patrol Helicopter' },
  { key: 'chinook', name: 'Chinook' },
  { key: 'crateLarge', name: 'Kiste Large Oil Rig' },
  { key: 'crateSmall', name: 'Kiste Small Oil Rig' },
] as const;
type Kind = (typeof KINDS)[number]['key'];
type Seen = Partial<Record<Kind, number>>;
const CRATE_KIND: Record<string, Kind> = { large_oil_rig: 'crateLarge', oil_rig_small: 'crateSmall' };
const TRACKED = ['CargoShip', 'PatrolHelicopter', 'CH47', 'Crate', 'Explosion'];

interface Marker {
  id: number;
  type: string;
  x: number;
  y: number;
}

interface Monument {
  token: string;
  x: number;
  y: number;
}

interface Stored {
  channelId: number;
  messageId: number;
  relayId: string;
  cards: boolean;
}

export interface Events {
  /** Siehe `App.eventsTick`; Ticks laufen nacheinander */
  tick(): Promise<void>;
  /** Neue Verbindung: Stand, Kartengröße und Monumente gelten nicht mehr */
  connected(): void;
  /** Der aktive Server wurde gewechselt: wie `connected` */
  switched(): void;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export function createEvents(opts: {
  db: Db;
  chat: ChatPort;
  servers: ServerLink;
  channelFor: () => number | undefined;
  now: () => number;
  timeZone: string;
  log: Log;
}): Events {
  const { db, chat, servers, channelFor, now, timeZone, log } = opts;
  const clock = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  const dateParts = new Intl.DateTimeFormat('de-DE', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const lastDate = (ms: number) => {
    const p = Object.fromEntries(dateParts.formatToParts(ms).map((x) => [x.type, x.value]));
    return `${p.day}.${p.month}. ${p.hour}:${p.minute}`;
  };

  /** zählt neue Verbindungen und Serverwechsel */
  let epoch = 0;
  let map: { size: number; monuments: Monument[] } | undefined;
  let prev: Marker[] | undefined;
  let lastId: number | undefined;
  /** Seit wann ein Event in dieser Verbindung aktiv ist */
  let activeSince = new Map<Kind, number>();
  /** Zuletzt gezeigter Inhalt der Karte (Nachricht, Inhalt), um nur bei Änderung zu bearbeiten */
  let shown: { messageId: number; key: string } | undefined;
  let queue: Promise<void> = Promise.resolve();

  const reset = () => {
    epoch += 1;
    map = undefined;
    prev = undefined;
    activeSince = new Map();
  };

  const readState = <T>(key: string): T | undefined => {
    const raw = db.select().from(rustState).where(eq(rustState.key, key)).get()?.value;
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  };
  const writeState = (key: string, value: unknown) =>
    db
      .insert(rustState)
      .values({ key, value: JSON.stringify(value) })
      .onConflictDoUpdate({ target: rustState.key, set: { value: JSON.stringify(value) } })
      .run();

  async function loadMap(): Promise<{ size: number; monuments: Monument[] }> {
    const info = (await servers.request({ getInfo: {} })).info as { mapSize?: unknown } | undefined;
    const res = (await servers.request({ getMap: {} })).map as { monuments?: unknown } | undefined;
    const list = Array.isArray(res?.monuments) ? (res.monuments as Record<string, unknown>[]) : [];
    return {
      size: num(info?.mapSize),
      monuments: list.map((m) => ({ token: String(m.token ?? ''), x: num(m.x), y: num(m.y) })),
    };
  }

  async function fetchMarkers(): Promise<Marker[]> {
    const res = (await servers.request({ getMapMarkers: {} })).mapMarkers as { markers?: unknown } | undefined;
    const raw = Array.isArray(res?.markers) ? (res.markers as Record<string, unknown>[]) : [];
    return raw
      .map((m) => ({ id: num(m.id), type: String(m.type ?? ''), x: num(m.x), y: num(m.y) }))
      .filter((m) => TRACKED.includes(m.type));
  }

  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

  /** Rig, an der eine Kiste liegt (höchstens 200 m) */
  const rigOf = (m: Marker, monuments: Monument[]) =>
    monuments
      .filter((o) => Object.hasOwn(RIGS, o.token) && dist(o, m) <= RIG_RADIUS_M)
      .sort((a, b) => dist(a, m) - dist(b, m))[0];

  /** Ids der Marker je Event */
  function idsByKind(markers: Marker[], monuments: Monument[]): Map<Kind, Set<number>> {
    const out = new Map<Kind, Set<number>>();
    for (const m of markers) {
      const rig = m.type === 'Crate' ? rigOf(m, monuments) : undefined;
      const kind: Kind | undefined =
        m.type === 'CargoShip'
          ? 'cargo'
          : m.type === 'PatrolHelicopter'
            ? 'heli'
            : m.type === 'CH47'
              ? 'chinook'
              : rig
                ? CRATE_KIND[rig.token]
                : undefined;
      if (kind) out.set(kind, (out.get(kind) ?? new Set()).add(m.id));
    }
    return out;
  }

  /** Merkt Zeitpunkte neu erschienener Events (im ersten Stand nur, wenn noch keiner gemerkt ist) */
  function remember(relayId: string, before: Marker[] | undefined, after: Marker[], monuments: Monument[]) {
    const current = idsByKind(after, monuments);
    const was = before && idsByKind(before, monuments);
    const all = readState<Record<string, Seen>>(STATE_SEEN) ?? {};
    const seen: Seen = { ...all[relayId] };
    let changed = false;
    for (const { key } of KINDS) {
      const ids = current.get(key);
      if (!ids) {
        activeSince.delete(key);
        continue;
      }
      if (!activeSince.has(key)) activeSince.set(key, now());
      const appeared = was ? [...ids].some((id) => !was.get(key)?.has(id)) : seen[key] === undefined;
      if (appeared) {
        seen[key] = now();
        changed = true;
      }
    }
    if (changed) writeState(STATE_SEEN, { ...all, [relayId]: seen });
  }

  function lines(before: Marker[], after: Marker[], size: number, monuments: Monument[]): string[] {
    const time = clock.format(now());
    const pos = (m: { x: number; y: number }) => ` (${gridLabel(m.x, m.y, size) ?? 'auf See'})`;
    const ofType = (list: Marker[], type: string) => list.filter((m) => m.type === type).sort((a, b) => a.id - b.id);
    const added = (type: string) => {
      const known = new Set(ofType(before, type).map((m) => m.id));
      return ofType(after, type).filter((m) => !known.has(m.id));
    };
    const removed = (type: string) => {
      const current = new Set(ofType(after, type).map((m) => m.id));
      return ofType(before, type).filter((m) => !current.has(m.id));
    };
    const out: string[] = [];
    for (const m of added('CargoShip')) out.push(`${time} Cargo Ship ist erschienen${pos(m)}`);
    for (const _ of removed('CargoShip')) out.push(`${time} Cargo Ship hat die Karte verlassen`);
    for (const m of added('PatrolHelicopter')) out.push(`${time} Patrol Helicopter ist erschienen${pos(m)}`);
    const explosions = added('Explosion');
    for (const heli of removed('PatrolHelicopter')) {
      const near = explosions
        .filter((e) => dist(e, heli) <= SHOT_RADIUS_M)
        .sort((a, b) => dist(a, heli) - dist(b, heli))[0];
      out.push(
        near
          ? `${time} Patrol Helicopter wurde abgeschossen${pos(near)}`
          : `${time} Patrol Helicopter hat die Karte verlassen`,
      );
    }
    for (const m of added('CH47')) out.push(`${time} Chinook ist erschienen${pos(m)}`);
    for (const m of added('Crate')) {
      const rig = rigOf(m, monuments);
      if (rig) out.push(`${time} Verschlossene Kiste an der ${RIGS[rig.token]}${pos(m)}`);
    }
    return out;
  }

  /** Hält die Karte „Events“ im Kanal `events` aktuell (Regeln wie `infoMessage`) */
  async function publish(relayId: string, why: string | undefined): Promise<void> {
    const channelId = channelFor();
    if (channelId === undefined) return;
    const seen = readState<Record<string, Seen>>(STATE_SEEN)?.[relayId] ?? {};
    const fields: CardField[] = KINDS.map(({ key, name }) => {
      const since = why === undefined ? activeSince.get(key) : undefined;
      const at = seen[key];
      return {
        name,
        value:
          since !== undefined
            ? `aktiv seit ${clock.format(since)}`
            : at !== undefined
              ? `zuletzt ${lastDate(at)}`
              : 'noch nie gesehen',
      };
    });
    if (why !== undefined) fields.push({ name: 'Rust+', value: neutral(why, 200) });
    const cards = cardModes(chat).cards;
    const content = cards ? '' : ['Events', NOTE, ...fields.map((f) => `${f.name}: ${f.value}`)].join('\n');
    const extra = cards
      ? { cards: fitCards([{ title: 'Events', text: NOTE, fields, tone: why === undefined ? 'info' : 'warning' }]) }
      : undefined;
    const key = JSON.stringify([content, extra, relayId]);

    const stored = readState<Stored>(STATE_MESSAGE);
    if (stored?.channelId === channelId && stored.cards === cards) {
      if (shown?.messageId === stored.messageId && shown.key === key) return;
      try {
        await chat.edit(stored.messageId, content, extra);
        shown = { messageId: stored.messageId, key };
        if (stored.relayId !== relayId) writeState(STATE_MESSAGE, { ...stored, relayId });
        return;
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        if (code !== 'NOT_FOUND' && code !== 'FORBIDDEN') throw e;
        log('events', `Nachricht fehlt, sende neu: ${String(e)}`);
      }
    }
    const messageId = await chat.send(channelId, content, extra);
    shown = { messageId, key };
    writeState(STATE_MESSAGE, { channelId, messageId, relayId, cards });
  }

  async function run(): Promise<void> {
    const server = servers.active();
    if (!server) return;
    const connectionId = servers.connectionId();
    if (!servers.connected() || connectionId === undefined) {
      activeSince = new Map();
      const why =
        servers
          .statusLines()
          .find((l) => l.startsWith('Rust+: '))
          ?.slice('Rust+: '.length) ?? 'nicht verbunden';
      try {
        await publish(server.relayId, why);
      } catch (e) {
        log('events', `Karte fehlgeschlagen: ${String(e)}`);
      }
      return;
    }
    // Neue Verbindung, auch wenn `connected()` noch nicht gelaufen ist
    if (connectionId !== lastId) {
      reset();
      lastId = connectionId;
    }
    const started = epoch;
    let text: string[] = [];
    try {
      if (!map) {
        const loaded = await loadMap();
        if (epoch !== started) return;
        map = loaded;
      }
      const markers = await fetchMarkers();
      // Neue Verbindung oder Serverwechsel während der Abfrage: der Stand gehört nicht mehr dazu
      if (epoch !== started) return;
      const before = prev;
      prev = markers;
      remember(server.relayId, before, markers, map.monuments);
      if (before) text = lines(before, markers, map.size, map.monuments);
    } catch (e) {
      log('events', `Abfrage fehlgeschlagen: ${String(e)}`);
      return;
    }
    const channelId = channelFor();
    if (text.length > 0 && channelId !== undefined) {
      try {
        await chat.send(channelId, text.join('\n'));
      } catch (e) {
        log('events', `Senden fehlgeschlagen: ${String(e)}`);
      }
    }
    try {
      await publish(server.relayId, undefined);
    } catch (e) {
      log('events', `Karte fehlgeschlagen: ${String(e)}`);
    }
  }

  return {
    connected: reset,
    switched: reset,
    tick() {
      const result = queue.then(run);
      queue = result.catch(() => {});
      return result;
    },
  };
}
