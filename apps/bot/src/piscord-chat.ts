import { PiscordBot, type ButtonDto } from '@piscord/bot';
import type {
  Button,
  Card,
  ChatChannel,
  ChatMessage,
  ChatPort,
  Interaction,
  MemberRole,
} from '@rust-companion/core/chat.js';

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
  private readonly interactionListeners: ((i: Interaction) => void)[] = [];
  private readonly statusListeners: ((s: string) => void)[] = [];
  private readonly dmChannels = new Set<number>();
  private readonly names = new Map<string, string>();
  private readonly roles = new Map<string, MemberRole>();
  private readonly bots = new Set<string>();
  private readonly channelList = new Map<number, { position: number; channel: ChatChannel }>();
  private readonly channelListeners: (() => void)[] = [];
  private caps: ReadonlySet<string> = new Set();
  private failure: { code: string; botRemoved: boolean; message: string } | undefined;

  constructor(private readonly opts: PiscordChatOptions) {}

  /**
   * RCP-0059: letzter Fehler, mit dem die Verbindung endgültig scheiterte (`failed`), z. B. `BOT_CODE_INVALID`; die
   * Meldung stammt vom Paket bzw. von Piscord und enthält nie den Bot-Code.
   */
  lastFailure(): { code: string; botRemoved: boolean; message: string } | undefined {
    return this.failure;
  }

  capabilities(): ReadonlySet<string> {
    return this.caps;
  }

  onMessage(cb: (m: ChatMessage) => void): void {
    this.messageListeners.push(cb);
  }

  onInteraction(cb: (i: Interaction) => void): void {
    this.interactionListeners.push(cb);
  }

  onChannels(cb: () => void): void {
    this.channelListeners.push(cb);
  }

  channels(): ChatChannel[] {
    return [...this.channelList.values()]
      .sort((a, b) => a.position - b.position || a.channel.id - b.channel.id)
      .map((e) => e.channel);
  }

  private setBot(fingerprint: string, bot: boolean | undefined): void {
    if (bot) this.bots.add(fingerprint);
    else this.bots.delete(fingerprint);
  }

  memberRole(fingerprint: string): MemberRole | undefined {
    return this.roles.get(fingerprint);
  }

  private setChannel(c: { id: number; name: string; kind: 'text' | 'voice' | 'dm'; position: number }): void {
    if (c.kind === 'dm') this.dmChannels.add(c.id);
    else this.channelList.set(c.id, { position: c.position, channel: { id: c.id, name: c.name, kind: c.kind } });
  }

  private channelsChanged(): void {
    for (const cb of this.channelListeners) cb();
  }

  onStatus(cb: (s: string) => void): void {
    this.statusListeners.push(cb);
  }

  async connect(): Promise<void> {
    const bot = await PiscordBot.create({ url: this.opts.url, keyFile: this.opts.keyFile, botCode: this.opts.botCode });
    this.bot = bot;
    bot.on('status', (status, error) => {
      if (error) this.opts.log?.('piscord', `${error.code}: ${error.message}`);
      if (status === 'failed' && error) this.failure = failureOf(error);
      for (const cb of this.statusListeners) cb(status);
    });
    bot.on('welcome', (w) => {
      this.caps = new Set(w.capabilities ?? []);
      this.dmChannels.clear();
      this.channelList.clear();
      for (const c of w.channels) this.setChannel(c);
      for (const m of w.members) {
        this.names.set(m.fingerprint, m.nickname);
        this.roles.set(m.fingerprint, m.role);
        this.setBot(m.fingerprint, m.bot);
      }
      this.channelsChanged();
    });
    for (const event of ['channel.created', 'channel.updated'] as const) {
      bot.on(event, (c) => {
        this.setChannel(c);
        this.channelsChanged();
      });
    }
    bot.on('channels.reordered', (r) => {
      this.dmChannels.clear();
      this.channelList.clear();
      for (const c of r.channels) this.setChannel(c);
      this.channelsChanged();
    });
    bot.on('channel.deleted', (c) => {
      this.dmChannels.delete(c.channelId);
      this.channelList.delete(c.channelId);
      this.channelsChanged();
    });
    bot.on('member.updated', (m) => {
      this.names.set(m.fingerprint, m.nickname);
      this.roles.set(m.fingerprint, m.role);
      this.setBot(m.fingerprint, m.bot);
    });
    bot.on('message.created', (m) => {
      if (m.author === bot.fingerprint) return;
      const msg: ChatMessage = {
        channelId: m.channelId,
        messageId: m.id,
        author: m.author,
        content: m.content,
        dm: this.dmChannels.has(m.channelId),
        ...(this.bots.has(m.author) && { bot: true as const }),
      };
      for (const cb of this.messageListeners) cb(msg);
    });
    bot.on('interaction.created', (i) => {
      for (const cb of this.interactionListeners) cb(i);
    });
    try {
      await bot.connect();
    } catch (e) {
      if (!this.failure) this.failure = failureOf(e);
      throw e;
    }
  }

  async close(): Promise<void> {
    await this.bot?.close();
  }

  async send(
    channelId: number,
    content: string,
    extra?: { cards?: Card[]; alarm?: boolean; buttons?: Button[][]; attachments?: string[] },
  ): Promise<number> {
    if (!this.bot) throw new Error('nicht verbunden');
    const payload = {
      channelId,
      content,
      ...(extra?.cards && { cards: extra.cards }),
      ...(extra?.buttons && { buttons: extra.buttons as ButtonDto[][] }),
      ...(extra?.attachments && { attachments: extra.attachments }),
      ...(extra?.alarm && { priority: 'alarm' as const }),
    };
    return (await this.bot.request('message.send', payload)).id;
  }

  async upload(channelId: number, file: { name: string; mime: string; data: Uint8Array }): Promise<string> {
    if (!this.bot) throw new Error('nicht verbunden');
    return this.bot.upload(channelId, file);
  }

  async edit(
    messageId: number,
    content: string,
    extra?: { cards?: Card[]; buttons?: Button[][] | null; attachments?: string[] },
  ): Promise<void> {
    if (!this.bot) throw new Error('nicht verbunden');
    await this.bot.request('message.edit', {
      messageId,
      content,
      ...(extra?.cards && { cards: extra.cards }),
      ...(extra?.buttons !== undefined && { buttons: extra.buttons as ButtonDto[][] | null }),
      ...(extra?.attachments && { attachments: extra.attachments }),
    });
  }

  async delete(messageId: number): Promise<void> {
    if (!this.bot) throw new Error('nicht verbunden');
    await this.bot.request('message.delete', { messageId });
  }

  async respond(id: string, text?: string): Promise<void> {
    if (!this.bot) throw new Error('nicht verbunden');
    await this.bot.request('interaction.respond', { id, ...(text !== undefined && { text }) });
  }

  async openDm(fingerprint: string): Promise<number> {
    if (!this.bot) throw new Error('nicht verbunden');
    const channel = await this.bot.request('dm.open', { fingerprint });
    this.dmChannels.add(channel.id);
    return channel.id;
  }

  memberName(fingerprint: string): string | undefined {
    return this.names.get(fingerprint);
  }
}

/** RCP-0059: Fehlerkennung und „Bot entfernt“ (Piscord: `AUTH_FAILED` mit `botRemoved`, oder `KICKED`) aus einem Fehler des Pakets */
export function failureOf(e: unknown): { code: string; botRemoved: boolean; message: string } {
  const o = (e ?? {}) as { code?: unknown; details?: unknown; message?: unknown };
  const code = typeof o.code === 'string' ? o.code : 'INTERNAL';
  const details = (o.details ?? {}) as { botRemoved?: unknown };
  return {
    code,
    botRemoved: code === 'KICKED' || details.botRemoved === true,
    message: typeof o.message === 'string' ? o.message : '',
  };
}
