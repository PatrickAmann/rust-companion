// Teamchat-Brücke: Kanal `team` <-> Teamchat im Spiel.
import type { ChatMessage, ChatPort } from './chat.js';
import type { Log } from './log.js';
import { neutral, printable } from './rustplus/ports.js';
import type { ServerLink } from './servers.js';

const GAME_LIMIT = 128;
const ECHO_MS = 60_000;

export interface TeamChat {
  /** Verarbeitet einen Broadcast der Verbindung zum aktiven Server (nur `teamMessage`) */
  broadcast(b: Record<string, unknown>): void;
  /** Neue Verbindung: meldet den Teamchat beim Server an */
  connected(): void;
  /** Nachricht aus Piscord; geht nur dann ins Spiel, wenn sie im Kanal `team` steht und kein Befehl ist */
  message(m: ChatMessage): void;
}

export function createTeamChat(opts: {
  chat: ChatPort;
  servers: ServerLink;
  channelFor: () => number | undefined;
  /** Befehle im Teamchat des Spiels */
  commands?: { time(): Promise<string> };
  now: () => number;
  log: Log;
}): TeamChat {
  const { chat, servers, channelFor, commands, now, log } = opts;
  /** ins Spiel gesendete Texte, die als Echo zurückkommen können */
  let sent: { steamId: string; text: string; at: number }[] = [];
  let queue: Promise<void> = Promise.resolve();
  /** eine `!time`-Antwort steht aus: weitere `!time` bis dahin ignorieren (Spam) */
  let timePending = false;

  const prune = (t: number) => {
    sent = sent.filter((s) => t - s.at <= ECHO_MS);
  };

  /** Sendet ins Spiel; liefert den Grund, wenn es nicht ging */
  const deliver = async (text: string): Promise<string | undefined> => {
    if (!servers.connected()) {
      const line = servers.statusLines().find((l) => l.startsWith('Rust+: '));
      return line ? line.slice('Rust+: '.length) : 'nicht verbunden';
    }
    // vor der Anfrage merken: das Echo kann vor der Antwort eintreffen
    prune(now());
    const entry = { steamId: servers.playerId() ?? '', text, at: now() };
    sent.push(entry);
    try {
      await servers.request({ sendTeamMessage: { message: text } });
    } catch (e) {
      sent = sent.filter((s) => s !== entry);
      log('teamchat', `Senden ins Spiel fehlgeschlagen: ${String(e)}`);
      return 'Server antwortet nicht';
    }
    return undefined;
  };

  const send = async (m: ChatMessage, text: string): Promise<void> => {
    const reason = await deliver(text);
    if (reason !== undefined) await chat.send(m.channelId, `Nicht ins Spiel gesendet: ${reason}`);
  };

  const fit = (line: string): string => {
    const chars = [...line];
    return chars.length > GAME_LIMIT ? `${chars.slice(0, GAME_LIMIT - 1).join('')}…` : chars.join('');
  };

  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch((e: unknown) => log('teamchat', `Antwort fehlgeschlagen: ${String(e)}`));
  };

  const answerTime = async (time: () => Promise<string>): Promise<void> => {
    const reason = await deliver(fit(printable(await time(), Infinity)));
    if (reason !== undefined) log('teamchat', `!time im Spiel nicht beantwortet: ${reason}`);
  };

  return {
    broadcast(b) {
      const msg = (b.teamMessage as { message?: Record<string, unknown> } | undefined)?.message;
      if (!msg) return;
      const steamId = String(msg.steamId ?? '');
      const raw = String(msg.message ?? '');
      const t = now();
      prune(t);
      const echo = sent.findIndex((s) => s.steamId === steamId && s.text === raw);
      if (echo >= 0) {
        sent.splice(echo, 1);
        return;
      }
      if (commands && !timePending && raw.trim().toLowerCase() === '!time') {
        timePending = true;
        enqueue(() =>
          answerTime(commands.time).finally(() => {
            timePending = false;
          }),
        );
      }
      const text = neutral(raw, 500);
      const channelId = channelFor();
      if (!text || channelId === undefined) return;
      chat
        .send(channelId, `${neutral(String(msg.name ?? ''), 50)}: ${text}`)
        .catch((e: unknown) => log('teamchat', `Senden in den Kanal fehlgeschlagen: ${String(e)}`));
    },
    connected() {
      servers
        .request({ getTeamChat: {} })
        .catch((e: unknown) => log('teamchat', `getTeamChat fehlgeschlagen: ${String(e)}`));
    },
    message(m) {
      if (m.dm || m.bot || m.channelId !== channelFor()) return;
      const content = m.content.trim();
      if (!content || content.startsWith('!')) return;
      const name = printable(chat.memberName(m.author) ?? m.author.slice(0, 8), Infinity);
      const text = fit(`[${name}] ${printable(content, Infinity)}`);
      enqueue(() => send(m, text));
    },
  };
}
