// Kartenbild: `!rust karte` und die Live-Nachricht im Kanal `info` (alle 5 min bearbeiten, ohne `editAttachments` neu senden und alte löschen).
import { eq } from 'drizzle-orm';
import { cardModes, fitCards } from './cards.js';
import type { Card, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { rustState } from './db/schema.js';
import type { Log } from './log.js';
import { neutral } from './rustplus/ports.js';
import type { ServerLink } from './servers.js';

export interface MapMarker {
  kind: 'cargo' | 'heli' | 'chinook' | 'crate';
  x: number;
  y: number;
}

export interface MapTeamMember {
  name: string;
  x: number;
  y: number;
  online: boolean;
  alive: boolean;
}

export interface MapInput {
  jpg: Uint8Array;
  width: number;
  height: number;
  oceanMargin: number;
  mapSize: number;
  team: MapTeamMember[];
  markers: MapMarker[];
}

/** Zeichnet das Kartenbild (JPEG). Der Kern lädt keine Zeichenbibliothek; der Bot übergibt seinen Zeichner über `AppOptions.renderMap`. */
export type MapRenderer = (input: MapInput) => Promise<Uint8Array>;

const STATE_KEY = 'mapMessage';
const RIG_RADIUS_M = 200;
const RIGS = ['large_oil_rig', 'oil_rig_small'];
const KINDS: Record<string, MapMarker['kind']> = { CargoShip: 'cargo', PatrolHelicopter: 'heli', CH47: 'chinook' };

interface Monument {
  token: string;
  x: number;
  y: number;
}

interface MapData {
  connectionId: number;
  jpg: Uint8Array;
  width: number;
  height: number;
  oceanMargin: number;
  mapSize: number;
  monuments: Monument[];
}

interface Stored {
  channelId: number;
  messageId: number;
  relayId: string;
  /** Gesendete Karten; fehlt bei Textdarstellung */
  cards?: Card[];
  /** Gesendeter Text bei Textdarstellung */
  content?: string;
  /** Alte Nachrichten, die nicht gelöscht werden konnten; jeder Tick versucht es erneut */
  stale?: number[];
  /** Zuletzt eingetragener Grund (Bearbeitung ohne Verbindung) */
  why?: string;
}

export interface MapModule {
  /** Siehe `App.mapTick`; Ticks laufen nacheinander */
  tick(): Promise<void>;
  /** `!rust karte`: Bild oder Grund in den Kanal */
  command(channelId: number): Promise<void>;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

export function createMap(opts: {
  db: Db;
  chat: ChatPort;
  servers: ServerLink;
  renderMap: MapRenderer;
  channelFor: () => number | undefined;
  now: () => number;
  timeZone: string;
  log: Log;
}): MapModule {
  const { db, chat, servers, renderMap, channelFor, now, timeZone, log } = opts;
  const clock = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const hhmm = () => clock.format(now());

  let data: MapData | undefined;
  let queue: Promise<void> = Promise.resolve();

  const reason = () =>
    servers
      .statusLines()
      .find((l) => l.startsWith('Rust+: '))
      ?.slice('Rust+: '.length) ?? 'nicht verbunden';

  async function load(connectionId: number): Promise<MapData> {
    if (data?.connectionId === connectionId) return data;
    const info = (await servers.request({ getInfo: {} })).info as { mapSize?: unknown } | undefined;
    const map = (await servers.request({ getMap: {} })).map as Record<string, unknown> | undefined;
    const jpg = map?.jpgImage;
    if (!(jpg instanceof Uint8Array) || num(info?.mapSize) <= 0) throw new Error('Kartendaten unvollständig');
    return (data = {
      connectionId,
      jpg,
      width: num(map?.width),
      height: num(map?.height),
      oceanMargin: num(map?.oceanMargin),
      mapSize: num(info?.mapSize),
      monuments: list(map?.monuments).map((m) => ({ token: String(m.token ?? ''), x: num(m.x), y: num(m.y) })),
    });
  }

  /** Bild des aktiven Servers; wirft bei Fehlern */
  async function render(connectionId: number): Promise<Uint8Array> {
    const map = await load(connectionId);
    const teamInfo = (await servers.request({ getTeamInfo: {} })).teamInfo as { members?: unknown } | undefined;
    const rawMarkers = (await servers.request({ getMapMarkers: {} })).mapMarkers as { markers?: unknown } | undefined;
    const team = list(teamInfo?.members)
      .map((m) => ({
        name: String(m.name ?? ''),
        x: num(m.x),
        y: num(m.y),
        online: m.isOnline === true,
        alive: m.isAlive === true,
      }))
      // Ohne bekannte Position (0/0) gibt es nichts einzuzeichnen
      .filter((m) => m.x !== 0 || m.y !== 0);
    const markers: MapMarker[] = [];
    for (const m of list(rawMarkers?.markers)) {
      const pos = { x: num(m.x), y: num(m.y) };
      const kind = KINDS[String(m.type)];
      if (kind) markers.push({ kind, ...pos });
      else if (
        m.type === 'Crate' &&
        map.monuments.some((o) => RIGS.includes(o.token) && Math.hypot(o.x - pos.x, o.y - pos.y) <= RIG_RADIUS_M)
      )
        markers.push({ kind: 'crate', ...pos });
    }
    return renderMap({ ...map, team, markers });
  }

  /** Lädt das Bild hoch und baut die Nachricht dazu */
  async function prepare(channelId: number, jpg: Uint8Array, serverName: string) {
    const time = hhmm();
    const image = await chat.upload(channelId, {
      name: `karte-${time.replace(':', '')}.jpg`,
      mime: 'image/jpeg',
      data: jpg,
    });
    if (cardModes(chat).cards) {
      const cards = fitCards([
        { title: `Karte: ${serverName}`, image, footer: `Stand ${time}`, tone: 'info' as const },
      ]);
      return { image, content: '', cards };
    }
    return { image, content: `Karte: ${serverName} · Stand ${time}`, cards: undefined };
  }
  type Prepared = Awaited<ReturnType<typeof prepare>>;

  /** Gemerkter Inhalt zu einer vorbereiteten Nachricht */
  const shown = (p: Prepared) => (p.cards ? { cards: p.cards } : { content: p.content });

  /** Sendet die vorbereitete Nachricht; liefert, was gesendet wurde */
  async function sendPrepared(
    channelId: number,
    p: Prepared,
  ): Promise<Omit<Stored, 'relayId'> & { messageId: number }> {
    const messageId = await chat.send(channelId, p.content, {
      ...(p.cards && { cards: p.cards }),
      attachments: [p.image],
    });
    return { channelId, messageId, ...shown(p) };
  }

  /** Lädt das Bild hoch und sendet die Nachricht */
  const post = async (channelId: number, jpg: Uint8Array, serverName: string) =>
    sendPrepared(channelId, await prepare(channelId, jpg, serverName));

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

  const gone = (e: unknown) => {
    const code = (e as { code?: unknown } | null)?.code;
    return code === 'NOT_FOUND' || code === 'FORBIDDEN';
  };

  /** Löscht eine Nachricht; `false`, wenn sie noch existieren könnte */
  async function remove(messageId: number): Promise<boolean> {
    try {
      await chat.delete(messageId);
      return true;
    } catch (e) {
      if (gone(e)) return true;
      log('map', `Nachricht ${messageId} nicht gelöscht: ${String(e)}`);
      return false;
    }
  }

  /**
   * Neues Bild in den Kanal `info`: mit `editAttachments` wird die gemerkte Nachricht bearbeitet (kein Ton),
   * sonst neu gesendet, die alte gelöscht und die neue gemerkt
   */
  async function publish(channelId: number, jpg: Uint8Array, server: { relayId: string; name: string }): Promise<void> {
    const old = readStored();
    const prepared = await prepare(channelId, jpg, neutral(server.name, 100));
    if (old && old.channelId === channelId && chat.capabilities?.().has('editAttachments')) {
      try {
        await chat.edit(old.messageId, prepared.content, {
          ...(prepared.cards && { cards: prepared.cards }),
          attachments: [prepared.image],
        });
        const { cards: _c, content: _t, why: _w, ...base } = old;
        store({ ...base, ...shown(prepared), relayId: server.relayId });
        return;
      } catch (e) {
        // NOT_FOUND kann auch ein ungültiger Upload sein: die alte Nachricht wird danach trotzdem gelöscht
        log('map', `Bearbeiten fehlgeschlagen: ${String(e)}`);
      }
    }
    // Ein gescheitertes Bearbeiten rollt zurück, der Upload bleibt frei
    const sent = await sendPrepared(channelId, prepared);
    const stale = old?.stale ?? [];
    if (old && !(await remove(old.messageId))) stale.push(old.messageId);
    store({ ...sent, relayId: server.relayId, ...(stale.length > 0 && { stale }) });
  }

  async function commandRun(channelId: number): Promise<void> {
    const server = servers.active();
    const connectionId = servers.connectionId();
    if (!server || !servers.connected() || connectionId === undefined) {
      await chat.send(channelId, `Keine Karte: ${reason()}`);
      return;
    }
    let jpg: Uint8Array;
    try {
      jpg = await render(connectionId);
    } catch (e) {
      log('map', `Bild fehlgeschlagen: ${String(e)}`);
      await chat.send(channelId, 'Keine Karte: Server antwortet nicht');
      return;
    }
    try {
      // Im Kanal `info` wird das dortige Bild erneuert statt ein zweites zu senden
      if (channelId === channelFor()) await publish(channelId, jpg, server);
      else await post(channelId, jpg, neutral(server.name, 100));
    } catch (e) {
      log('map', `Hochladen fehlgeschlagen: ${String(e)}`);
      await chat.send(channelId, 'Keine Karte: Hochladen fehlgeschlagen');
    }
  }

  async function run(): Promise<void> {
    const channelId = channelFor();
    if (channelId === undefined) return;
    let stored = readStored();
    if (stored?.stale?.length) {
      const left: number[] = [];
      for (const id of stored.stale) if (!(await remove(id))) left.push(id);
      const { stale: _, ...rest } = stored;
      stored = { ...rest, ...(left.length > 0 && { stale: left }) };
      store(stored);
    }
    const server = servers.active();
    const connectionId = servers.connectionId();

    if (!server || !servers.connected() || connectionId === undefined) {
      if (!stored) return;
      const why = neutral(reason(), 200);
      if (stored.why === why) return;
      try {
        if (stored.cards) {
          const cards = fitCards(
            stored.cards.map((c) => ({ ...c, fields: [{ name: 'Rust+', value: why }], tone: 'warning' as const })),
          );
          await chat.edit(stored.messageId, '', { cards });
        } else await chat.edit(stored.messageId, `${stored.content ?? 'Karte'}\nRust+: ${why}`);
        store({ ...stored, why });
      } catch (e) {
        if (!gone(e)) throw e;
        log('map', `Nachricht fehlt: ${String(e)}`);
        store({ ...stored, why });
      }
      return;
    }

    let jpg: Uint8Array;
    try {
      jpg = await render(connectionId);
    } catch (e) {
      log('map', `Bild fehlgeschlagen: ${String(e)}`);
      return;
    }
    // Der Server kann während der Abfrage gewechselt haben: dann kommt der nächste Tick
    if (servers.active()?.relayId !== server.relayId) return;
    await publish(channelId, jpg, server);
  }

  const enqueue = (task: () => Promise<void>) => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };

  return {
    command: (channelId) => enqueue(() => commandRun(channelId)),
    tick: () => enqueue(run),
  };
}
