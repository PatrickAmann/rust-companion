// Uhrzeit im Spiel (`!time`) und Messung, wie schnell Tag und Nacht in echter Zeit vergehen.
import { eq } from 'drizzle-orm';
import type { Db } from './db/index.js';
import { rustState } from './db/schema.js';
import type { Log } from './log.js';
import type { ServerLink } from './servers.js';

const STATE_KEY = 'gameTime';
const MS_PER_MINUTE = 60_000;
const MAX_GAP_MINUTES = 5;
const KNOWN_MINUTES = 5;

type Phase = 'day' | 'night';
/** Mittlere Spielstunden je echter Minute, gemessen über `minutes` echte Minuten */
interface Measure {
  rate: number;
  minutes: number;
}
type Stored = Record<string, { day?: Measure; night?: Measure }>;

interface Sample {
  relayId: string;
  connectionId: number | undefined;
  at: number;
  time: number;
  phase: Phase;
}

export interface GameTime {
  /** Misst einmal; ohne aktiven Server oder Verbindung ohne Wirkung */
  tick(): Promise<void>;
  /** Antwort auf `!time` */
  command(): Promise<string>;
}

export function createGameTime(opts: { db: Db; servers: ServerLink; now: () => number; log: Log }): GameTime {
  const { db, servers, now, log } = opts;
  let last: Sample | undefined;

  const load = (): Stored => {
    const raw = db.select().from(rustState).where(eq(rustState.key, STATE_KEY)).get()?.value;
    try {
      return raw ? (JSON.parse(raw) as Stored) : {};
    } catch {
      return {};
    }
  };
  const save = (value: Stored) =>
    db
      .insert(rustState)
      .values({ key: STATE_KEY, value: JSON.stringify(value) })
      .onConflictDoUpdate({ target: rustState.key, set: { value: JSON.stringify(value) } })
      .run();

  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  /** Fragt die Zeit und nimmt eine Probe auf; ohne aktiven Server oder Verbindung `undefined` */
  async function measure() {
    const active = servers.active();
    if (!active || !servers.connected()) return undefined;
    const { relayId } = active;
    const connectionId = servers.connectionId();
    const res = await servers.request({ getTime: {} });
    const t = (res.time ?? {}) as Record<string, unknown>;
    const time = num(t.time);
    const sunrise = num(t.sunrise);
    const sunset = num(t.sunset);
    const phase: Phase = sunrise <= time && time < sunset ? 'day' : 'night';
    const current: Sample = { relayId, connectionId, at: now(), time, phase };
    const prev = last;
    last = current;
    if (
      prev &&
      prev.relayId === relayId &&
      prev.connectionId === connectionId &&
      prev.phase === phase &&
      current.at > prev.at
    ) {
      const minutes = (current.at - prev.at) / MS_PER_MINUTE;
      const hours = (time - prev.time + 24) % 24;
      if (minutes <= MAX_GAP_MINUTES && hours > 0) {
        const all = load();
        const entry = (all[relayId] ??= {});
        const old = entry[phase];
        const total = (old?.minutes ?? 0) + minutes;
        entry[phase] = { rate: ((old ? old.rate * old.minutes : 0) + hours) / total, minutes: total };
        save(all);
      }
    }
    return { relayId, time, sunrise, sunset, phase };
  }

  return {
    async tick() {
      await measure().catch((e: unknown) => log('time', `Abfrage fehlgeschlagen: ${String(e)}`));
    },
    async command() {
      const result = await measure().catch(() => 'error' as const);
      if (result === undefined) {
        const why =
          servers
            .statusLines()
            .find((l) => l.startsWith('Rust+: '))
            ?.slice('Rust+: '.length) ?? 'nicht verbunden';
        return `Keine Zeit: ${why}`;
      }
      if (result === 'error') return 'Keine Zeit: Server antwortet nicht';
      const { relayId, time, sunrise, sunset, phase } = result;
      const hour = Math.floor(time);
      const minute = Math.floor((time - hour) * 60);
      const clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      const m = load()[relayId]?.[phase];
      if (!m || m.minutes < KNOWN_MINUTES || !(m.rate > 0)) return `${clock} (Tag-/Nacht-Länge wird noch gemessen)`;
      const gameHours = phase === 'day' ? sunset - time : (sunrise - time + 24) % 24;
      const n = Math.max(1, Math.ceil(gameHours / m.rate));
      return `${clock} – ${n === 1 ? '1 Minute' : `${n} Minuten`} bis ${phase === 'day' ? 'Nacht' : 'Tag'}`;
    },
  };
}
