// Info-Kanal: Live-Karte „Server“ (bzw. Text), die der Bot im Kanal `info` durch Bearbeiten aktuell hält.
import { eq } from 'drizzle-orm';
import type { A2s } from './a2s.js';
import type { BmModule } from './bm.js';
import { cardModes, fitCards } from './cards.js';
import type { CardField, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { rustState } from './db/schema.js';
import type { Log } from './log.js';
import type { ServerLink } from './servers.js';
import { neutral } from './rustplus/ports.js';

const STATE_KEY = 'infoMessage';
const MS_PER_MINUTE = 60_000;

interface Stand {
  relayId: string;
  name: string;
  /** Zeitpunkt der Abfrage (ms) */
  at: number;
  /** Wipe-Zeitpunkt in Sekunden; „vor <dauer>“ wird bei jedem Aufbau neu berechnet */
  wipeTime: number;
  /** Alle Felder außer `Wipe` */
  fields: CardField[];
}

interface Stored {
  channelId: number;
  messageId: number;
  relayId: string;
  /** Fehlt bei alten Einträgen: Darstellung unbekannt */
  cards?: boolean;
}

export interface Info {
  /** Siehe `App.infoTick`; Ticks laufen nacheinander */
  tick(): Promise<void>;
}

const number = new Intl.NumberFormat('de-DE');
const plain = new Intl.NumberFormat('de-DE', { useGrouping: false });
/** Zahl mit Tausenderpunkt (ohne: `grouped = false`, für Kartengröße und Seed); alles andere als Fremdtext */
const formatted = (raw: unknown, max = 30, grouped = true): string => {
  const n = typeof raw === 'string' && raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? (grouped ? number : plain).format(n) : neutral(String(raw ?? ''), max);
};

export function createInfo(opts: {
  db: Db;
  chat: ChatPort;
  servers: ServerLink;
  bm: Pick<BmModule, 'address'>;
  a2s?: A2s;
  channelFor: () => number | undefined;
  formatDuration: (ms: number) => string;
  now: () => number;
  timeZone: string;
  log: Log;
}): Info {
  const { db, chat, servers, bm, a2s, channelFor, formatDuration, now, timeZone, log } = opts;
  const dateParts = new Intl.DateTimeFormat('de-DE', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const clock = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const hhmm = (ms: number) => clock.format(ms);
  const wipeDate = (ms: number) => {
    const p = Object.fromEntries(dateParts.formatToParts(ms).map((x) => [x.type, x.value]));
    return `${p.day}.${p.month}. ${p.hour}:${p.minute}`;
  };

  let last: Stand | undefined;
  let a2sFailed = false;
  let queue: Promise<void> = Promise.resolve();

  /** Uhrzeit im Spiel mit Zeit bis zum nächsten Sonnenauf- bzw. -untergang */
  function gameTime(t: Record<string, unknown>): string {
    const time = Number(t.time);
    const sunrise = Number(t.sunrise);
    const sunset = Number(t.sunset);
    const dayLength = Number(t.dayLengthMinutes);
    // Genau bei `sunrise` ist Tag, genau bei `sunset` Nacht
    const night = (time - sunset + 24) % 24 < (sunrise - sunset + 24) % 24;
    const hours = ((night ? sunrise : sunset) - time + 24) % 24;
    const h = Math.floor(time);
    const clockText = `${String(h).padStart(2, '0')}:${String(Math.floor((time - h) * 60)).padStart(2, '0')}`;
    return `${clockText} · ${night ? 'Tag' : 'Nacht'} in ${formatDuration((hours * dayLength * MS_PER_MINUTE) / 24)}`;
  }

  async function leistung(relayId: string): Promise<CardField | undefined> {
    const address = a2s && bm.address(relayId);
    if (!a2s || !address) return undefined;
    try {
      const rules = await a2s.rules(address.ip, address.queryPort);
      a2sFailed = false;
      if (rules.fps === undefined || rules.ent_cnt === undefined) return undefined;
      return { name: 'Leistung', value: `${formatted(rules.fps)} FPS · ${formatted(rules.ent_cnt)} Entities` };
    } catch (e) {
      if (!a2sFailed) log('info', `A2S-Abfrage fehlgeschlagen: ${String(e)}`);
      a2sFailed = true;
      return undefined;
    }
  }

  /** Frischer Stand vom Server; `undefined` ohne Verbindung oder bei Fehler (mit Grund) */
  async function fetchStand(relayId: string, serverName: string): Promise<Stand | { why: string }> {
    try {
      const [infoRes, timeRes] = await Promise.all([
        servers.request({ getInfo: {} }),
        servers.request({ getTime: {} }),
      ]);
      const info = infoRes.info as Record<string, unknown> | undefined;
      const time = timeRes.time as Record<string, unknown> | undefined;
      if (!info || !time) return { why: 'Server antwortet nicht' };
      const fields: CardField[] = [
        {
          name: 'Spieler',
          value: `${formatted(info.players)}/${formatted(info.maxPlayers)} · Queue ${formatted(info.queuedPlayers ?? 0)}`,
        },
        { name: 'Im Spiel', value: gameTime(time) },
        {
          name: 'Karte',
          value: `${formatted(info.mapSize, 30, false)} · Seed ${formatted(info.seed ?? 0, 30, false)}`,
        },
      ];
      const perf = await leistung(relayId);
      if (perf) fields.push(perf);
      return {
        relayId,
        name: neutral(String(info.name ?? serverName), 100) || neutral(serverName, 100),
        at: now(),
        wipeTime: Number(info.wipeTime),
        fields,
      };
    } catch (e) {
      log('info', `Abfrage fehlgeschlagen: ${String(e)}`);
      return { why: 'Server antwortet nicht' };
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

  async function run(): Promise<void> {
    const channelId = channelFor();
    const server = servers.active();
    if (channelId === undefined || !server) return;

    let stand: Stand | undefined;
    let why: string | undefined;
    if (servers.connected()) {
      const fresh = await fetchStand(server.relayId, server.name);
      if ('why' in fresh) why = fresh.why;
      else stand = last = fresh;
    } else {
      why =
        servers
          .statusLines()
          .find((l) => l.startsWith('Rust+: '))
          ?.slice('Rust+: '.length) ?? 'nicht verbunden';
    }
    // Der Server kann während der Abfrage gewechselt haben: dann kommt der nächste Tick
    if (servers.active()?.relayId !== server.relayId) return;
    stand ??= last?.relayId === server.relayId ? last : undefined;

    const title = `Server: ${stand?.name ?? neutral(server.name, 100)}`;
    const fields = [...(stand?.fields ?? [])];
    if (stand) {
      const wipeMs = stand.wipeTime * 1000;
      fields.splice(1, 0, { name: 'Wipe', value: `${wipeDate(wipeMs)} (vor ${formatDuration(now() - wipeMs)})` });
    }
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

    const stored = readStored();
    // Neu senden nur, wenn die gemerkte Nachricht fehlt, der Kanal oder die Darstellung wechselt
    if (stored?.channelId === channelId && stored.cards === cards) {
      try {
        await chat.edit(stored.messageId, content, extra);
        if (stored.relayId !== server.relayId) store({ ...stored, relayId: server.relayId });
        return;
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        if (code !== 'NOT_FOUND' && code !== 'FORBIDDEN') throw e;
        log('info', `Nachricht fehlt, sende neu: ${String(e)}`);
      }
    }
    const messageId = await chat.send(channelId, content, extra);
    store({ channelId, messageId, relayId: server.relayId, cards });
  }

  return {
    tick() {
      const result = queue.then(run);
      queue = result.catch(() => {});
      return result;
    },
  };
}
