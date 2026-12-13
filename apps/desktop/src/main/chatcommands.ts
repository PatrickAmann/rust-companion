// Befehle im Teamchat des Spiels (`!time`, `!timer`), seit RCP-0056 allein in der App (der Bot antwortet nicht mehr).
// Die App schreibt in den Teamchat nur als Antwort auf einen dort getippten Befehl, nie von selbst.
// Im Log stehen weder Inhalte des Teamchats noch Namen.
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';

const GAME_LIMIT = 128;
/** Nach einem angenommenen Befehl werden weitere derselben Art so lange still verworfen */
export const COMMAND_COOLDOWN_MS = 3_000;
/** Zufällige Wartezeit vor einer Antwort (RCP-0056): antwortet in der Zeit eine andere App, schweigt diese */
export const ANSWER_DELAY_MIN_MS = 300;
export const ANSWER_DELAY_MAX_MS = 1_500;

type Kind = 'time' | 'timer';

/**
 * Form der Antworten je Befehl, unabhängig vom Absender (RCP-0056): `!time` wie beim Bot und in `gametime.ts`
 * des Kerns, `!timer` wie `activity.ts` sie baut (Bestätigung, Liste, Fehler, Aufruf). Eine gekürzte Antwort
 * (`…` am Ende) passt über ihren Anfang.
 */
const ANSWER_FORMS: Record<Kind, RegExp[]> = {
  time: [/^\d{2}:\d{2} – \d+ Minuten? bis (Tag|Nacht)$/, /^\d{2}:\d{2} \(Tag-\/Nacht-Länge wird noch gemessen\)$/],
  timer: [/^Timer: /, /^Timer „.*“ läuft: \d+ min$/, /^Keine Timer\. Anlegen: !timer /, /^Aufruf: !timer /],
};

/** Ist der Text eine Antwort auf einen Befehl dieser Art (von welcher App auch immer)? */
export function isAnswer(kind: Kind, text: string): boolean {
  return ANSWER_FORMS[kind].some((re) => re.test(text.trim()));
}

/** Antwort auf `!timer`; mit `timerId` kündigt die App den Ablauf dieses Timers an, wenn sie selbst geantwortet hat */
export interface TimerAnswer {
  text: string;
  timerId?: number;
}

export interface ChatCommands {
  /** Broadcast der Verbindung zum aktiven Server (nur `teamMessage`) */
  broadcast(b: Record<string, unknown>): void;
  /** Neue Verbindung oder gerade eingeschaltet: meldet den Teamchat beim Server an */
  subscribe(): void;
  /**
   * Ein Timer aus `!timer` ist abgelaufen: Ansage im Teamchat nur, wenn diese App das Anlegen bestätigt hat (eine
   * späte Antwort auf den Befehl), eingeschaltet und mit Verbindung
   */
  expired(timerId: number, text: string): void;
  /** Timer abgebrochen: keine Ansage mehr */
  forget(timerId: number): void;
}

/** Zerlegt die Angaben von `!timer`: `null` bei falschem Aufruf, ohne Angaben die Liste */
export function parseTimerCommand(args: string): { list: true } | { name: string; minutes: number } | null {
  const rest = args.trim();
  if (!rest) return { list: true };
  const m = /^(?:(.*\S)\s+)?(\d{1,5})$/.exec(rest);
  if (!m) return null;
  return { name: m[1] ?? 'Timer', minutes: Number(m[2]) };
}

const randomDelay = () => ANSWER_DELAY_MIN_MS + Math.random() * (ANSWER_DELAY_MAX_MS - ANSWER_DELAY_MIN_MS);

export function createChatCommands(opts: {
  servers: ServerLink;
  enabled: () => boolean;
  /** Antwort auf `!time` */
  time: () => Promise<string>;
  /** Legt einen Timer an bzw. listet die laufenden; liefert die Antwort für den Teamchat */
  timer: (cmd: { list: true } | { name: string; minutes: number }, by: string) => TimerAnswer;
  now: () => number;
  /** Bestätigte Verbindung (siehe `link.ts`) */
  connected: () => boolean;
  /** Wartezeit vor einer Antwort in ms; Standard zufällig 300 bis 1500 (Tests: 0) */
  delay?: () => number;
  log: Log;
}): ChatCommands {
  const { servers, enabled, time, timer, now, connected, log } = opts;
  const delay = opts.delay ?? randomDelay;
  /** Zeitpunkt des letzten angenommenen Befehls je Art */
  const accepted = new Map<Kind, number>();
  let queue: Promise<void> = Promise.resolve();
  /** eine Antwort je Befehl steht aus: weitere bis dahin ignorieren (Spam); `true`: schon beantwortet (andere App) */
  const pending = new Map<Kind, { answered: boolean }>();
  /** Timer aus `!timer`, deren Anlegen diese App im Teamchat bestätigt hat */
  const confirmed = new Set<number>();
  let subscribed: number | undefined;

  const fit = (line: string): string => {
    const chars = [...printable(line, Infinity)];
    return chars.length > GAME_LIMIT ? `${chars.slice(0, GAME_LIMIT - 1).join('')}…` : chars.join('');
  };

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

  /**
   * Nimmt einen Befehl an: wartet zufällig, baut die Antwort und schickt sie, wenn bis dahin keine Antwort auf
   * dieselbe Frage im Teamchat stand. `prepare` läuft sofort (ein Timer entsteht in jeder App), `build` erst nach
   * der Wartezeit (`!time` fragt den Server nur, wenn diese App antwortet).
   */
  function answer(kind: Kind, prepare: () => TimerAnswer | undefined, build?: () => Promise<string>): void {
    if (pending.has(kind)) return;
    const last = accepted.get(kind);
    if (last !== undefined && now() - last < COMMAND_COOLDOWN_MS) return;
    accepted.set(kind, now());
    const state = { answered: false };
    pending.set(kind, state);
    let ready: TimerAnswer | undefined;
    try {
      ready = prepare();
    } catch (e) {
      pending.delete(kind);
      return log('teamchat', `!${kind} nicht beantwortet: ${String(e)}`);
    }
    const wait = sleep(delay());
    queue = queue
      .then(async () => {
        await wait;
        if (state.answered) return log('teamchat', `!${kind} schon von einer anderen App beantwortet`);
        const text = ready?.text ?? (await build!());
        if (state.answered) return log('teamchat', `!${kind} schon von einer anderen App beantwortet`);
        if (!enabled()) return;
        if (!connected()) return log('teamchat', `!${kind} nicht beantwortet: keine Verbindung`);
        await servers.request({ sendTeamMessage: { message: fit(text) } });
        if (ready?.timerId !== undefined) confirmed.add(ready.timerId);
      })
      .catch((e: unknown) => log('teamchat', `!${kind} nicht beantwortet: ${String(e)}`))
      .finally(() => pending.delete(kind));
  }

  return {
    broadcast(b) {
      const msg = (b.teamMessage as { message?: Record<string, unknown> } | undefined)?.message;
      if (!msg || !enabled()) return;
      const raw = String(msg.message ?? '').trim();
      // Antwort auf eine offene Frage, von wem auch immer (auch die eigene kommt erst nach dem Senden)
      for (const [kind, state] of pending) if (isAnswer(kind, raw)) state.answered = true;
      // Antworten beginnen nie mit `!`, lösen also nichts aus
      if (!raw.startsWith('!')) return;
      const lower = raw.toLowerCase();
      if (lower === '!time') return answer('time', () => undefined, time);
      const m = /^!timer(?:\s+(.*))?$/i.exec(raw);
      if (!m) return;
      const cmd = parseTimerCommand(m[1] ?? '');
      const by = printable(String(msg.name ?? ''), 40) || 'Teamchat';
      answer('timer', () =>
        cmd ? timer(cmd, by) : { text: 'Aufruf: !timer <Name> <Minuten> oder !timer für die Liste' },
      );
    },
    subscribe() {
      const id = connected() ? servers.connectionId() : undefined;
      // einmal je Verbindung: danach schickt der Server die Broadcasts des Teamchats
      if (!enabled() || id === undefined || id === subscribed) return;
      subscribed = id;
      servers.request({ getTeamChat: {} }).catch((e: unknown) => {
        if (subscribed === id) subscribed = undefined;
        log('teamchat', `getTeamChat fehlgeschlagen: ${String(e)}`);
      });
    },
    expired(timerId, text) {
      if (!confirmed.delete(timerId) || !enabled()) return;
      queue = queue
        .then(async () => {
          if (!connected()) return log('teamchat', 'Ansage nicht gesendet: keine Verbindung');
          await servers.request({ sendTeamMessage: { message: fit(text) } });
        })
        .catch((e: unknown) => log('teamchat', `Ansage nicht gesendet: ${String(e)}`));
    },
    forget(timerId) {
      confirmed.delete(timerId);
    },
  };
}
