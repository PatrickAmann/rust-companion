// Events: Cargo Ship, Patrol Helicopter, Chinook und Oil-Rig-Kisten aus den Kartenmarkern im Kanal `events`.
import type { ChatPort } from './chat.js';
import type { Log } from './log.js';
import type { ServerLink } from './servers.js';
import { gridLabel } from './team.js';

const SHOT_RADIUS_M = 500;
const RIG_RADIUS_M = 200;
const RIGS: Record<string, string> = { large_oil_rig: 'Large Oil Rig', oil_rig_small: 'Small Oil Rig' };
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
  chat: ChatPort;
  servers: ServerLink;
  channelFor: () => number | undefined;
  now: () => number;
  timeZone: string;
  log: Log;
}): Events {
  const { chat, servers, channelFor, now, timeZone, log } = opts;
  const clock = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  /** zählt neue Verbindungen und Serverwechsel */
  let epoch = 0;
  let map: { size: number; monuments: Monument[] } | undefined;
  let prev: Marker[] | undefined;
  let since: number | undefined;
  let queue: Promise<void> = Promise.resolve();

  const reset = () => {
    epoch += 1;
    map = undefined;
    prev = undefined;
  };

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
      const rig = monuments
        .filter((o) => Object.hasOwn(RIGS, o.token) && dist(o, m) <= RIG_RADIUS_M)
        .sort((a, b) => dist(a, m) - dist(b, m))[0];
      if (rig) out.push(`${time} Verschlossene Kiste an der ${RIGS[rig.token]}${pos(m)}`);
    }
    return out;
  }

  async function run(): Promise<void> {
    const connectedSince = servers.connectedSince();
    if (!servers.active() || !servers.connected() || connectedSince === undefined) return;
    // Neue Verbindung, auch wenn `connected()` noch nicht gelaufen ist
    if (connectedSince !== since) {
      reset();
      since = connectedSince;
    }
    const started = epoch;
    let text: string[];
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
      if (!before) return;
      text = lines(before, markers, map.size, map.monuments);
    } catch (e) {
      log('events', `Abfrage fehlgeschlagen: ${String(e)}`);
      return;
    }
    const channelId = channelFor();
    if (text.length === 0 || channelId === undefined) return;
    try {
      await chat.send(channelId, text.join('\n'));
    } catch (e) {
      log('events', `Senden fehlgeschlagen: ${String(e)}`);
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
