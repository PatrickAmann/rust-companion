// Raid-Alarm: Alarm-Pushes und verpasste Alarme als Nachricht an Kanal `alarme` oder per DM.
import { eq } from 'drizzle-orm';
import { cardModes, fitCards, lineField } from './cards.js';
import type { Card, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { accounts, rustState, serverPlayers, servers as serversTable } from './db/schema.js';
import type { Log } from './log.js';
import { neutral, type HistoryEntry, type PushNotification } from './rustplus/ports.js';
import { isAppOwner, type ServerLink } from './servers.js';

const DUPLICATE_MS = 10_000;
const AMEND_MS = 2 * 60_000;
const MISSED_DUPLICATE_MS = 2 * 60_000;
const MISSED_LIMIT = 20;
const ALIVE_KEY = 'aliveAt';
const ALIVE_INTERVAL_MS = 60_000;

type Account = typeof accounts.$inferSelect;
/** `card`: als Karte gesendet (sonst als Text), die Ergänzung folgt demselben Modus */
type Sent = { messageId: number; dm: boolean; card: boolean }[];

/** Nachricht in beiden Darstellungen; `card` nur, wenn der Piscord-Server Karten kann */
interface Message {
  text: string;
  /** Erwähnungen, Nachrichtentext neben der Karte */
  mention: string;
  card?: Card;
  /** Alarm-Priorität (nur im Kanal, nur mit Fähigkeit `alarms`) */
  alarm?: boolean;
  /** Lehnt der Server die Karte ab (BAD_REQUEST), geht der Text */
  textFallback?: true;
}

const contentOf = (m: Message, dm: boolean) => (m.card ? (dm ? '' : m.mention) : m.text);

interface Counted {
  /** baut die Nachricht mit den Gegner-Angaben für den Zeitpunkt `at` */
  /** `asCard` erzwingt Karte oder Text, sonst gilt der Modus des Servers */
  build: (at: number, asCard?: boolean) => Message;
  count: number;
  last: number;
  /** abgeschlossen, sobald die erste Nachricht gesendet (oder gescheitert) ist */
  sent: Promise<Sent>;
  /** Ergänzungen laufen nacheinander */
  edits: Promise<void>;
}

export interface Alarms {
  /** Alarm-Push eines Accounts */
  onPush(account: Account, p: PushNotification): void;
  /** Test-Alarm für den Server; `channelId`: Kanal, in den er ging (`undefined`: per DM), `delivered`: Zahl der Nachrichten */
  test(relayId: string, serverName: string): Promise<{ channelId?: number; delivered: number }>;
  /** Hält Alarm-Pushes zurück, bis `reportMissed` sie gegen die verpassten Einträge abgleicht (Fenster ab jetzt) */
  holdPushes(): void;
  /** Meldet Alarme aus dem Verlauf nach `since` (ms; `undefined`: nichts) als verpasst und gibt gehaltene Pushes frei */
  reportMissed(since: number | undefined, histories: { account: Account; entries: HistoryEntry[] }[]): Promise<void>;
  /** Lebendmarke (ms) des letzten Laufs */
  lastAlive(): number | undefined;
  /** Startet die minütliche Lebendmarke */
  startAlive(): void;
  /** Schreibt die Lebendmarke ein letztes Mal und beendet den Takt */
  stopAlive(): void;
}

export function createAlarms(opts: {
  db: Db;
  chat: ChatPort;
  servers: ServerLink;
  channelFor: () => number | undefined;
  now: () => number;
  log: Log;
  timeZone: string;
  /** Gegner-Zeilen für die Nachricht (RCP-0009) */
  enemies?: (relayId: string, at: number, hhmm: (ms: number) => string) => string[];
}): Alarms {
  const { db, chat, servers, channelFor, now, log, timeZone, enemies } = opts;
  const timeFormat = new Intl.DateTimeFormat('de-DE', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const hhmm = (ms: number) => timeFormat.format(ms);
  const failed = (what: string) => (e: unknown) => log('alarm', `${what} fehlgeschlagen: ${String(e)}`);

  const counted = new Map<string, Counted>();
  let missed: { key: string; at: number }[] = [];
  let missedAt = 0;
  let held: (() => void)[] | undefined;
  let aliveStarted = false;
  let aliveStopped = false;
  let aliveTimer: NodeJS.Timeout | undefined;

  const serverName = (relayId: string, fallback: unknown) =>
    neutral(
      db.select().from(serversTable).where(eq(serversTable.relayId, relayId)).get()?.name ??
        (typeof fallback === 'string' ? fallback : ''),
      100,
    ) || neutral(relayId, 100);

  const writeAlive = () => {
    const value = String(now());
    db.insert(rustState)
      .values({ key: ALIVE_KEY, value })
      .onConflictDoUpdate({ target: rustState.key, set: { value } })
      .run();
  };

  /** Fingerprints aktiver Kopplungen, die im Team sind; ohne Team die mit Spieler-Token für den Server plus `extra` */
  async function mentions(relayId: string, extra?: string): Promise<{ fingerprints: string[]; online: string }> {
    const team = await servers.team(relayId);
    // RCP-0057: über die App gekoppelte Accounts gehören keinem Mitglied (keine Erwähnung, keine DM)
    const active = db
      .select()
      .from(accounts)
      .where(eq(accounts.status, 'active'))
      .all()
      .filter((a) => !isAppOwner(a.fingerprint));
    let fingerprints: string[];
    if (team) {
      const ids = new Set(team.map((m) => m.steamId));
      fingerprints = active.filter((a) => ids.has(a.steamId)).map((a) => a.fingerprint);
    } else {
      const holders = new Set(
        db
          .select()
          .from(serverPlayers)
          .where(eq(serverPlayers.relayId, relayId))
          .all()
          .map((p) => p.fingerprint),
      );
      fingerprints = active
        .filter((a) => holders.has(a.fingerprint) || a.fingerprint === extra)
        .map((a) => a.fingerprint);
    }
    const names = team?.filter((m) => m.online).map((m) => neutral(m.name, 50)) ?? [];
    const online = team ? (names.length ? names.join(', ') : 'niemand') : 'unbekannt';
    return { fingerprints, online };
  }

  /** Sendet eine Nachricht; Alarme fallen auf Text zurück, wenn der Server die Karte ablehnt */
  async function post(channelId: number, message: Message, dm: boolean): Promise<Sent[number]> {
    const extra = {
      ...(message.card && { cards: fitCards([message.card]) }),
      ...(!dm && message.alarm && { alarm: true as const }),
    };
    const send = (m: Message, x: typeof extra) =>
      Object.keys(x).length ? chat.send(channelId, contentOf(m, dm), x) : chat.send(channelId, contentOf(m, dm));
    try {
      return { messageId: await send(message, extra), dm, card: message.card !== undefined };
    } catch (e) {
      if (!message.card || !message.textFallback || (e as { code?: unknown } | null)?.code !== 'BAD_REQUEST') throw e;
      log('alarm', `Karte abgelehnt (${String(e)}): Alarm als Text gesendet`);
      const plain: Message = { text: message.text, mention: message.mention };
      const { alarm } = extra;
      return { messageId: await send(plain, alarm ? { alarm } : {}), dm, card: false };
    }
  }

  /** Sendet in den Kanal `alarme`, sonst je Mitglied per DM */
  async function deliver(message: Message, dmTo: string[]): Promise<{ sent: Sent; channelId?: number }> {
    const channelId = channelFor();
    if (channelId !== undefined) return { sent: [await post(channelId, message, false)], channelId };
    if (dmTo.length === 0) log('alarm', 'Kein Kanal `alarme` und niemand zu erwähnen: Alarm nicht zugestellt');
    const sent: Sent = [];
    for (const fp of dmTo) {
      try {
        sent.push(await post(await chat.openDm(fp), message, true));
      } catch (e) {
        failed(`DM an ${fp}`)(e);
      }
    }
    return { sent };
  }

  /** Gegner-Zeilen; ein Fehler darf den Alarm nicht aufhalten */
  function enemyLines(relayId: string, at: number): string[] {
    try {
      return enemies?.(relayId, at, hhmm) ?? [];
    } catch (e) {
      failed('Gegner-Angaben')(e);
      return [];
    }
  }

  function body(
    head: string,
    text: string,
    at: number,
    fingerprints: string[],
    online: string,
    enemy: string[],
  ): string {
    return [
      head,
      `${text} (${hhmm(at)})`,
      ...(fingerprints.length ? [`Team: ${fingerprints.map((f) => `<@${f}>`).join(' ')}`] : []),
      `Online im Spiel: ${online}`,
      ...enemy,
    ].join('\n');
  }

  /** Raid-Alarm als Text oder Karte; `head` ist der Titel im Text, `cardTitle` der der Karte */
  function raid(o: {
    head: string;
    cardTitle: string;
    text: string;
    shownAt: number;
    fingerprints: string[];
    online: string;
    enemy: string[];
    tone: 'danger' | 'info';
    asCard?: boolean;
  }): Message {
    const modes = cardModes(chat);
    const mention = o.fingerprints.map((f) => `<@${f}>`).join(' ');
    const text = body(o.head, o.text, o.shownAt, o.fingerprints, o.online, o.enemy);
    if (!(o.asCard ?? modes.cards)) return { text, mention, alarm: modes.alarms };
    const card: Card = {
      title: o.cardTitle,
      ...(o.text && { text: o.text }),
      tone: o.tone,
      timestamp: o.shownAt,
      fields: [
        { name: 'Uhrzeit', value: hhmm(o.shownAt) },
        { name: 'Online im Spiel', value: o.online.trim() ? o.online : 'unbekannt' },
        ...o.enemy.map((line) => lineField(line, true)),
      ],
    };
    return { text, mention, card, alarm: modes.alarms, textFallback: true };
  }

  async function amend(c: Counted): Promise<void> {
    const sent = await c.sent;
    const plain = c.build(c.last, false);
    const built = c.build(c.last, true);
    const count = `${c.count}×, zuletzt ${hhmm(c.last)}`;
    const asText: Message = { text: `${plain.text}\nAusgelöst: ${count}`, mention: plain.mention };
    const asCard: Message | undefined = built.card && {
      ...built,
      card: { ...built.card, fields: [...(built.card.fields ?? []), { name: 'Ausgelöst', value: count }] },
    };
    await Promise.all(
      sent.map((s) => {
        const message = s.card && asCard ? asCard : asText;
        const cards = message.card && { cards: fitCards([message.card]) };
        const content = contentOf(message, s.dm);
        return (cards ? chat.edit(s.messageId, content, cards) : chat.edit(s.messageId, content)).catch(
          failed('Ergänzung'),
        );
      }),
    );
  }

  /** Gibt gehaltene Pushes frei */
  function release(): void {
    const queued = held ?? [];
    held = undefined;
    for (const run of queued) {
      try {
        run();
      } catch (e) {
        failed('Alarm')(e);
      }
    }
  }

  function handlePush(account: Account, p: PushNotification, t: number): void {
    const relayId = typeof p.body.id === 'string' ? p.body.id : '';
    if (!relayId) return log('alarm', 'Alarm-Push ohne Server-ID ignoriert');
    const title = neutral(p.title, 100);
    const text = neutral(p.message, 300);
    if (t - missedAt <= MISSED_DUPLICATE_MS && missed.some((m) => m.key === JSON.stringify([relayId, title, text]))) {
      return;
    }
    const key = JSON.stringify([relayId, title]);
    const prev = counted.get(key);
    if (prev && t - prev.last <= DUPLICATE_MS) return;
    if (prev && t - prev.last <= AMEND_MS) {
      prev.count += 1;
      prev.last = t;
      prev.edits = prev.edits.then(() => amend(prev)).catch(failed('Ergänzung'));
      return;
    }
    const name = serverName(relayId, p.body.name);
    for (const [k, c] of counted) if (t - c.last > AMEND_MS) counted.delete(k);
    // build ist nur Platzhalter: amend liest es erst nach `await c.sent`, wo es gesetzt ist
    const entry: Counted = {
      build: () => ({ text: '', mention: '' }),
      count: 1,
      last: t,
      sent: Promise.resolve([]),
      edits: Promise.resolve(),
    };
    counted.set(key, entry);
    entry.sent = (async () => {
      const { fingerprints, online } = await mentions(relayId, account.fingerprint);
      entry.build = (at, asCard) =>
        raid({
          head: `Raid-Alarm: ${title} auf ${name}`,
          cardTitle: `Raid-Alarm: ${title} auf ${name}`,
          text,
          shownAt: t,
          fingerprints,
          online,
          enemy: enemyLines(relayId, at),
          tone: 'danger',
          asCard,
        });
      return (await deliver(entry.build(t), fingerprints)).sent;
    })()
      .catch((e: unknown) => {
        failed('Alarmnachricht')(e);
        return [];
      })
      .then((sent) => {
        // nichts zugestellt: die nächste Auslösung soll es erneut versuchen
        if (sent.length === 0 && counted.get(key) === entry) {
          counted.delete(key);
          // Auslösungen während der gescheiterten Zustellung nicht verlieren: neue Nachricht
          if (entry.count > 1) handlePush(account, p, entry.last);
        }
        return sent;
      });
  }

  return {
    onPush(account, p) {
      const t = now();
      if (held) held.push(() => handlePush(account, p, t));
      else handlePush(account, p, t);
    },

    holdPushes() {
      missedAt = now();
      held = [];
    },

    async test(relayId, name) {
      const { fingerprints, online } = await mentions(relayId);
      const server = neutral(name, 100);
      const at = now();
      const message = raid({
        head: `TEST – Raid-Alarm: Test auf ${server}`,
        cardTitle: `TEST – Raid-Alarm auf ${server}`,
        text: 'Das ist ein Test, kein Angriff.',
        shownAt: at,
        fingerprints,
        online,
        enemy: enemyLines(relayId, at),
        tone: 'info',
      });
      const { sent, channelId } = await deliver(message, fingerprints);
      return { channelId, delivered: sent.length };
    },

    async reportMissed(since, histories) {
      if (since === undefined) return release();
      const all = histories
        .flatMap(({ account, entries }) =>
          entries
            .filter((e) => e.body.type === 'alarm' && e.at > since && typeof e.body.id === 'string')
            .map((e) => ({
              account,
              at: e.at,
              relayId: e.body.id as string,
              title: neutral(e.title, 100),
              text: neutral(e.message, 300),
              name: e.body.name,
            })),
        )
        .sort((a, b) => a.at - b.at);
      const lastByKey = new Map<string, number>();
      const kept = all.filter((e) => {
        const key = JSON.stringify([e.relayId, e.title, e.text]);
        const last = lastByKey.get(key);
        if (last !== undefined && e.at - last <= DUPLICATE_MS) return false;
        lastByKey.set(key, e.at);
        return true;
      });
      missed = kept.map((e) => ({ key: JSON.stringify([e.relayId, e.title, e.text]), at: e.at }));
      release();
      if (kept.length === 0) return;
      const lines = kept
        .slice(0, MISSED_LIMIT)
        .map((e) => `${hhmm(e.at)} ${e.title} auf ${serverName(e.relayId, e.name)}: ${e.text}`);
      if (kept.length > MISSED_LIMIT) lines.push(`… und ${kept.length - MISSED_LIMIT} weitere`);
      const members = [...new Set(all.map((e) => e.account.fingerprint))];
      const text = ['Verpasste Alarme (Bot lief nicht):', ...lines].join('\n');
      const card: Card | undefined = cardModes(chat).cards
        ? { title: 'Verpasste Alarme (Bot lief nicht)', text: lines.join('\n'), tone: 'warning' }
        : undefined;
      await deliver({ text, mention: '', ...(card && { card, textFallback: true as const }) }, members);
    },

    lastAlive() {
      const value = db.select().from(rustState).where(eq(rustState.key, ALIVE_KEY)).get()?.value;
      return value === undefined ? undefined : Number(value);
    },

    startAlive() {
      if (aliveStopped) return;
      aliveStarted = true;
      try {
        writeAlive();
      } catch (e) {
        failed('Lebendmarke')(e);
      }
      aliveTimer = setInterval(() => {
        try {
          writeAlive();
        } catch (e) {
          failed('Lebendmarke')(e);
        }
      }, ALIVE_INTERVAL_MS);
      aliveTimer.unref();
    },

    stopAlive() {
      aliveStopped = true;
      clearInterval(aliveTimer);
      // ohne gestartete Marke (Fehlstart, Verlauf noch nicht gemeldet, Pushes noch gehalten) bleibt die alte stehen
      if (aliveStarted) writeAlive();
    },
  };
}
