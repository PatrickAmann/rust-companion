// Teamchat-Brücke: Teamchat im Spiel -> Kanal `team`. Nur lesend (RCP-0056): der Bot schreibt nie in den Teamchat.
import type { ChatPort } from './chat.js';
import type { Log } from './log.js';
import { neutral } from './rustplus/ports.js';
import type { ServerLink } from './servers.js';

export interface TeamChat {
  /** Verarbeitet einen Broadcast der Verbindung zum aktiven Server (nur `teamMessage`) */
  broadcast(b: Record<string, unknown>): void;
  /** Neue Verbindung: meldet den Teamchat beim Server an */
  connected(): void;
}

export function createTeamChat(opts: {
  chat: ChatPort;
  servers: ServerLink;
  channelFor: () => number | undefined;
  log: Log;
}): TeamChat {
  const { chat, servers, channelFor, log } = opts;
  return {
    broadcast(b) {
      const msg = (b.teamMessage as { message?: Record<string, unknown> } | undefined)?.message;
      if (!msg) return;
      const text = neutral(String(msg.message ?? ''), 500);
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
  };
}
