// RCP-0010-karten: PiscordChat reicht `cards` und `priority: 'alarm'` durch und merkt sich `capabilities` je Welcome.
// Ersetzt wird nur das externe Modul `@piscord/bot` (Netz), nicht Code des Projekts.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (d: never) => void;
const state = vi.hoisted(() => ({
  bots: [] as unknown[],
  /** Fähigkeiten, die das nächste Welcome trägt (`undefined`: Feld fehlt, älteres Piscord) */
  caps: ['cards', 'alarms'] as string[] | undefined,
}));

vi.mock('@piscord/bot', () => {
  class FakePiscordBot {
    fingerprint = 'bot:00';
    listeners = new Map<string, Listener[]>();
    requests: { t: string; d: Record<string, unknown> }[] = [];
    static async create() {
      const bot = new FakePiscordBot();
      state.bots.push(bot);
      return bot;
    }
    on(name: string, cb: Listener) {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), cb]);
    }
    welcome() {
      const w = { channels: [], members: [], ...(state.caps ? { capabilities: state.caps } : {}) };
      for (const cb of this.listeners.get('welcome') ?? []) cb(w as never);
    }
    async connect() {
      this.welcome();
    }
    async request(t: string, d: Record<string, unknown>) {
      this.requests.push({ t, d });
      return { id: 4711 };
    }
    async close() {}
  }
  return { PiscordBot: FakePiscordBot };
});

const { PiscordChat } = await import('../apps/bot/src/piscord-chat.js');

interface Bot {
  requests: { t: string; d: Record<string, unknown> }[];
  welcome(): void;
}
interface Chat {
  connect(): Promise<void>;
  capabilities?(): ReadonlySet<string>;
  send(channelId: number, content: string, extra?: { cards?: unknown[]; alarm?: boolean }): Promise<number>;
  edit(messageId: number, content: string, extra?: { cards?: unknown[] }): Promise<void>;
}
const lastBot = () => state.bots[state.bots.length - 1] as Bot;
const CARD = {
  title: 'Titel',
  text: 'Text',
  fields: [{ name: 'a', value: 'b', wide: true as const }],
  tone: 'danger' as const,
};

// caps = null: Welcome kommt ohne das Feld `capabilities` an (älteres Piscord).
async function connected(caps: string[] | null = ['cards', 'alarms']) {
  state.caps = caps ?? undefined;
  const chat = new PiscordChat({ url: 'ws://invalid.example/ws', keyFile: '/nonexistent/key' }) as unknown as Chat;
  await chat.connect();
  return chat;
}

beforeEach(() => {
  state.bots.length = 0;
  state.caps = ['cards', 'alarms'];
});

describe('RCP-0010-karten PiscordChat', () => {
  it('[AK Piscord-Fähigkeiten] capabilities() liefert die Fähigkeiten aus dem Welcome', async () => {
    const chat = await connected();
    expect([...chat.capabilities!()].sort()).toEqual(['alarms', 'cards']);
  });

  it('[AK Piscord-Fähigkeiten] ohne Fähigkeiten im Welcome (älteres Piscord): leere Menge', async () => {
    const chat = await connected(null);
    expect(chat.capabilities?.().size ?? 0).toBe(0);
  });

  it('[AK Piscord-Fähigkeiten] jedes neue Welcome ersetzt die Menge', async () => {
    const chat = await connected();
    state.caps = ['cards'];
    lastBot().welcome();
    expect([...chat.capabilities!()]).toEqual(['cards']);
    state.caps = undefined;
    lastBot().welcome();
    expect(chat.capabilities!().size).toBe(0);
  });

  it('[AK Piscord-Fähigkeiten] vor dem ersten Welcome ist die Menge leer', () => {
    const chat = new PiscordChat({ url: 'ws://invalid.example/ws', keyFile: '/nonexistent/key' }) as unknown as Chat;
    expect(chat.capabilities?.().size ?? 0).toBe(0);
  });

  it('[AK Durchreichen] send mit Karten und alarm: message.send mit cards und priority alarm', async () => {
    const chat = await connected();
    const id = await chat.send(7, 'content', { cards: [CARD], alarm: true });
    expect(id).toBe(4711);
    expect(lastBot().requests).toEqual([
      { t: 'message.send', d: { channelId: 7, content: 'content', cards: [CARD], priority: 'alarm' } },
    ]);
  });

  it('[AK Durchreichen] send mit Karten ohne alarm: keine priority', async () => {
    const chat = await connected();
    await chat.send(7, '', { cards: [CARD] });
    const d = lastBot().requests[0]!.d;
    expect(d['cards']).toEqual([CARD]);
    expect(d['priority']).toBeUndefined();
  });

  it('[AK Durchreichen] send ohne extra wirft nicht und sendet nur channelId und content', async () => {
    const chat = await connected();
    await expect(chat.send(7, 'nur Text')).resolves.toBe(4711);
    expect(lastBot().requests).toEqual([{ t: 'message.send', d: { channelId: 7, content: 'nur Text' } }]);
  });

  it('[AK Durchreichen] edit mit Karten: message.edit mit cards', async () => {
    const chat = await connected();
    await chat.edit(55, '', { cards: [CARD] });
    expect(lastBot().requests).toEqual([{ t: 'message.edit', d: { messageId: 55, content: '', cards: [CARD] } }]);
  });

  it('[AK Durchreichen] edit ohne extra wirft nicht; vorhandene Karten bleiben (keine cards im Request)', async () => {
    const chat = await connected();
    await expect(chat.edit(55, 'neu')).resolves.toBeUndefined();
    expect(lastBot().requests).toEqual([{ t: 'message.edit', d: { messageId: 55, content: 'neu' } }]);
  });
});
