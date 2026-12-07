// Info-Kanal: Live-Karte „Spieler online“ (bzw. Text) aus dem letzten Battlemetrics-Abruf.
import { eq } from 'drizzle-orm';
import { NO_MAPPING, type BmModule } from './bm.js';
import { cardModes, fitCards } from './cards.js';
import type { ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { rustState } from './db/schema.js';
import type { Log } from './log.js';

const STATE_KEY = 'playersMessage';
const MAX_TEXT = 3800;
const STALE_MS = 5 * 60_000;

interface Stored {
  channelId: number;
  messageId: number;
  relayId: string;
  /** Fehlt bei alten Einträgen: Darstellung unbekannt */
  cards?: boolean;
}

export interface Players {
  /** Siehe `App.playersTick`; Ticks laufen nacheinander */
  tick(): Promise<void>;
}

export function createPlayers(opts: {
  db: Db;
  chat: ChatPort;
  bm: Pick<BmModule, 'onlineList' | 'listReason'>;
  active: () => { relayId: string } | undefined;
  channelFor: () => number | undefined;
  now: () => number;
  timeZone: string;
  log: Log;
}): Players {
  const { db, chat, bm, active, channelFor, now, timeZone, log } = opts;
  const clock = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const hhmm = (ms: number) => clock.format(ms);

  let shown: { messageId: number; key: string } | undefined;
  let queue: Promise<void> = Promise.resolve();

  /** Zeilen so weit, dass Text samt „… und <rest> weitere“ in `MAX_TEXT` passt */
  function fit(lines: string[]): string {
    const more = (rest: number) => `… und ${rest} weitere`;
    let used = 0;
    let k = 0;
    // Zeile k passt, wenn alle Zeilen bis k samt Restzeile (für den Rest nach k) noch hineinpassen
    while (k < lines.length) {
      const next = used + lines[k]!.length + 1;
      const isLast = k === lines.length - 1;
      if (next - 1 > MAX_TEXT || (!isLast && next + more(lines.length - k - 1).length > MAX_TEXT)) break;
      used = next;
      k++;
    }
    return k === lines.length ? lines.join('\n') : [...lines.slice(0, k), more(lines.length - k)].join('\n');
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
    const server = active();
    if (channelId === undefined || !server) return;

    const list = bm.onlineList();
    const stored = readStored();
    const reason = list ? undefined : bm.listReason();
    // Ohne Zuordnung und ohne bisherige Nachricht gibt es nichts zu zeigen
    if (!list && !stored && reason === NO_MAPPING) return;

    let title = 'Spieler online';
    let text = reason ?? '';
    let footer: string | undefined;
    let tone: 'info' | 'warning' = 'warning';
    if (list) {
      title = `Spieler online: ${list.players.length} · ${list.serverName}`;
      text =
        list.players.length === 0
          ? 'Niemand online.'
          : fit(
              list.players.map((p) => {
                const g = p.groups.join(', ');
                return `${p.name} – ${p.duration}${g ? ` (getrackt: ${g})` : ''}`;
              }),
            );
      const stale = now() - list.at > STALE_MS;
      footer = stale ? `Letzter Stand ${hhmm(list.at)}` : `Battlemetrics ${hhmm(list.at)}`;
      tone = stale ? 'warning' : 'info';
    }

    const cards = cardModes(chat).cards;
    const content = cards ? '' : [title, text, ...(footer ? [footer] : [])].join('\n');
    const extra = cards ? { cards: fitCards([{ title, text, ...(footer && { footer }), tone }]) } : undefined;
    const key = JSON.stringify([content, extra]);

    // Neu senden nur, wenn die gemerkte Nachricht fehlt, der Kanal oder die Darstellung wechselt
    if (stored?.channelId === channelId && stored.cards === cards) {
      if (shown?.messageId === stored.messageId && shown.key === key) return;
      try {
        await chat.edit(stored.messageId, content, extra);
        shown = { messageId: stored.messageId, key };
        if (stored.relayId !== server.relayId) store({ ...stored, relayId: server.relayId });
        return;
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        if (code !== 'NOT_FOUND' && code !== 'FORBIDDEN') throw e;
        log('players', `Nachricht fehlt, sende neu: ${String(e)}`);
      }
    }
    const messageId = await chat.send(channelId, content, extra);
    shown = { messageId, key };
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
