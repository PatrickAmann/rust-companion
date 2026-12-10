// Befehle im Teamchat des Spiels (`!time`, `!timer`), schlanke Fassung von `packages/core/src/teamchat.ts` ohne Chat-Kanal.
// Im Log stehen weder Inhalte des Teamchats noch Namen.
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';

const GAME_LIMIT = 128;
/** Nach einem angenommenen Befehl werden weitere derselben Art so lange still verworfen */
export const COMMAND_COOLDOWN_MS = 3_000;

export interface ChatCommands {
  /** Broadcast der Verbindung zum aktiven Server (nur `teamMessage`) */
  broadcast(b: Record<string, unknown>): void;
  /** Neue Verbindung oder gerade eingeschaltet: meldet den Teamchat beim Server an */
  subscribe(): void;
  /** Sagt etwas im Teamchat (nur eingeschaltet und mit Verbindung); Fehler stehen im Log */
  say(text: string): void;
}

/** Zerlegt die Angaben von `!timer`: `null` bei falschem Aufruf, ohne Angaben die Liste */
export function parseTimerCommand(args: string): { list: true } | { name: string; minutes: number } | null {
  const rest = args.trim();
  if (!rest) return { list: true };
  const m = /^(?:(.*\S)\s+)?(\d{1,5})$/.exec(rest);
  if (!m) return null;
  return { name: m[1] ?? 'Timer', minutes: Number(m[2]) };
}

export function createChatCommands(opts: {
  servers: ServerLink;
  enabled: () => boolean;
  /** Antwort auf `!time` */
  time: () => Promise<string>;
  /** Legt einen Timer an bzw. listet die laufenden; liefert die Antwort für den Teamchat */
  timer: (cmd: { list: true } | { name: string; minutes: number }, by: string) => string;
  now: () => number;
  /** Bestätigte Verbindung (siehe `link.ts`) */
  connected: () => boolean;
  log: Log;
}): ChatCommands {
  const { servers, enabled, time, timer, now, connected, log } = opts;
  /** Zeitpunkt des letzten angenommenen Befehls je Art */
  const accepted = new Map<string, number>();
  let queue: Promise<void> = Promise.resolve();
  /** eine Antwort je Befehl steht aus: weitere bis dahin ignorieren (Spam) */
  const pending = new Set<string>();
  let subscribed: number | undefined;

  const fit = (line: string): string => {
    const chars = [...printable(line, Infinity)];
    return chars.length > GAME_LIMIT ? `${chars.slice(0, GAME_LIMIT - 1).join('')}…` : chars.join('');
  };

  function send(text: string, what: string): void {
    queue = queue
      .then(async () => {
        if (!connected()) return log('teamchat', `${what} nicht gesendet: keine Verbindung`);
        await servers.request({ sendTeamMessage: { message: fit(text) } });
      })
      .catch((e: unknown) => log('teamchat', `${what} nicht gesendet: ${String(e)}`));
  }

  function answer(kind: string, build: () => Promise<string> | string): void {
    if (pending.has(kind)) return;
    const last = accepted.get(kind);
    if (last !== undefined && now() - last < COMMAND_COOLDOWN_MS) return;
    accepted.set(kind, now());
    pending.add(kind);
    queue = queue
      .then(async () => {
        const text = await build();
        if (!connected()) return log('teamchat', `!${kind} nicht beantwortet: keine Verbindung`);
        await servers.request({ sendTeamMessage: { message: fit(text) } });
      })
      .catch((e: unknown) => log('teamchat', `!${kind} nicht beantwortet: ${String(e)}`))
      .finally(() => pending.delete(kind));
  }

  return {
    broadcast(b) {
      const msg = (b.teamMessage as { message?: Record<string, unknown> } | undefined)?.message;
      if (!msg || !enabled()) return;
      const raw = String(msg.message ?? '').trim();
      // eigene Antworten beginnen nie mit `!`, lösen also nichts aus
      if (!raw.startsWith('!')) return;
      const lower = raw.toLowerCase();
      if (lower === '!time') return answer('time', time);
      const m = /^!timer(?:\s+(.*))?$/i.exec(raw);
      if (!m) return;
      const cmd = parseTimerCommand(m[1] ?? '');
      const by = printable(String(msg.name ?? ''), 40) || 'Teamchat';
      answer('timer', () => (cmd ? timer(cmd, by) : 'Aufruf: !timer <Name> <Minuten> oder !timer für die Liste'));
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
    say(text) {
      if (enabled()) send(text, 'Ansage');
    },
  };
}
