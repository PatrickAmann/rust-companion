import type { ChatPort } from './chat.js';

export interface AppOptions {
  chat: ChatPort;
  version: string;
  now?: () => number;
  /** bekommt fertige Zeilen `<ISO-Zeitstempel> <bereich>: <text>` */
  log?: (line: string) => void;
}

export interface App {
  start(): Promise<void>;
  stop(): Promise<void>;
}

const STATUS_COMMAND = /^!rust status(?!\S)/i;

export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

export function createApp(opts: AppOptions): App {
  const { chat, version } = opts;
  const now = opts.now ?? Date.now;
  const write = opts.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const log = (area: string, text: string) => write(`${new Date(now()).toISOString()} ${area}: ${text}`);

  let status = 'connecting';
  let startedAt = now();

  chat.onStatus((s) => {
    status = s;
    log('piscord', s);
  });

  chat.onMessage((m) => {
    if (!STATUS_COMMAND.test(m.content.trim())) return;
    const reply = `rust-companion ${version}, läuft seit ${formatDuration(now() - startedAt)}, Piscord: ${status}`;
    chat.send(m.channelId, reply).catch((e: unknown) => log('app', `Antwort fehlgeschlagen: ${String(e)}`));
  });

  return {
    async start() {
      startedAt = now();
      await chat.connect();
    },
    async stop() {
      await chat.close();
    },
  };
}
