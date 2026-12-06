import { PiscordBot } from '@piscord/bot';
import type { ChatMessage, ChatPort } from './chat.js';

export interface PiscordChatOptions {
  url: string;
  keyFile: string;
  botCode?: string;
  /** für Fehlerdetails zu `failed`; Format der Zeile bestimmt der Aufrufer */
  log?: (area: string, text: string) => void;
}

export class PiscordChat implements ChatPort {
  private bot: PiscordBot | undefined;
  private readonly messageListeners: ((m: ChatMessage) => void)[] = [];
  private readonly statusListeners: ((s: string) => void)[] = [];

  constructor(private readonly opts: PiscordChatOptions) {}

  onMessage(cb: (m: ChatMessage) => void): void {
    this.messageListeners.push(cb);
  }

  onStatus(cb: (s: string) => void): void {
    this.statusListeners.push(cb);
  }

  async connect(): Promise<void> {
    const bot = await PiscordBot.create({ url: this.opts.url, keyFile: this.opts.keyFile, botCode: this.opts.botCode });
    this.bot = bot;
    bot.on('status', (status, error) => {
      if (error) this.opts.log?.('piscord', `${error.code}: ${error.message}`);
      for (const cb of this.statusListeners) cb(status);
    });
    bot.on('message.created', (m) => {
      if (m.author === bot.fingerprint) return;
      const msg: ChatMessage = { channelId: m.channelId, messageId: m.id, author: m.author, content: m.content };
      for (const cb of this.messageListeners) cb(msg);
    });
    await bot.connect();
  }

  async close(): Promise<void> {
    await this.bot?.close();
  }

  async send(channelId: number, content: string): Promise<void> {
    if (!this.bot) throw new Error('nicht verbunden');
    await this.bot.request('message.send', { channelId, content });
  }
}
