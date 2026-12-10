// RCP-0001: Einheitentests für createApp mit Fake-ChatPort (Befehl !rust status, Log der Status-Wechsel)
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import type { RustPlusAuth, RustPlusPush, RustPlusRelay } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ISO = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z';

class FakeChat implements ChatPort {
  sent: { channelId: number; content: string }[] = [];
  connected = 0;
  closed = 0;
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private statusCbs: ((s: string) => void)[] = [];
  async connect() {
    this.connected++;
  }
  async close() {
    this.closed++;
  }
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return this.sent.length;
  }
  async upload(): Promise<string> {
    return 'upload';
  }
  async edit(): Promise<void> {}
  async delete(): Promise<void> {}
  async openDm(): Promise<number> {
    return 99;
  }
  memberName(): string | undefined {
    return undefined;
  }
  channels() {
    return [];
  }
  memberRole() {
    return undefined;
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onStatus(cb: (s: string) => void) {
    this.statusCbs.push(cb);
  }
  say(content: string, channelId = 7, messageId = 1) {
    for (const cb of this.msgCbs) cb({ channelId, messageId, author: 'ab:cd', content, dm: false });
  }
  status(s: string) {
    for (const cb of this.statusCbs) cb(s);
  }
}

async function setup(version = '1.2.3') {
  const chat = new FakeChat();
  let t = Date.parse('2026-12-06T10:00:00Z');
  const logs: string[] = [];
  const db = openDb(':memory:');
  const auth = {} as RustPlusAuth;
  const push = {} as RustPlusPush;
  const relay = {} as RustPlusRelay;
  const app = createApp({ chat, db, auth, push, relay, version, now: () => t, log: (l: string) => logs.push(l) });
  await app.start();
  return { chat, app, logs, advance: (ms: number) => (t += ms) };
}

describe('RCP-0001 !rust status', () => {
  it('[AK Befehl] antwortet genau einmal im selben Kanal mit Version, Laufzeit und Status', async () => {
    const { chat, advance } = await setup('1.2.3');
    chat.status('connected');
    advance(3 * 60_000);
    chat.say('!rust status', 42);
    await vi.waitFor(() => expect(chat.sent.length).toBeGreaterThan(0));
    await sleep(30);
    expect(chat.sent).toHaveLength(1);
    expect(chat.sent[0]!.channelId).toBe(42);
    const c = chat.sent[0]!.content;
    expect(c).toContain('rust-companion 1.2.3');
    expect(c).toContain('läuft seit 3 min');
    expect(c).toContain('Piscord: connected');
  });

  it('[AK Befehl] Laufzeit 2 h 5 min', async () => {
    const { chat, advance } = await setup();
    chat.status('connected');
    advance((2 * 60 + 5) * 60_000);
    chat.say('!rust status');
    await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
    expect(chat.sent[0]!.content).toContain('läuft seit 2 h 5 min');
  });

  it('[AK Befehl] Verbindungsstatus kommt aus onStatus und ist aktuell', async () => {
    const { chat } = await setup();
    chat.status('connected');
    chat.status('reconnecting');
    chat.say('!rust status');
    await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
    expect(chat.sent[0]!.content).toContain('Piscord: reconnecting');
    expect(chat.sent[0]!.content).not.toContain('Piscord: connected');
  });

  it.each(['!RUST STATUS', '  !rust status  ', '!Rust Status', '\t!rust status\n'])(
    '[AK Befehl] Groß/Klein und Leerzeichen am Rand egal: %j',
    async (text) => {
      const { chat } = await setup();
      chat.status('connected');
      chat.say(text, 5);
      await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
      expect(chat.sent[0]!.channelId).toBe(5);
      expect(chat.sent[0]!.content).toContain('rust-companion 1.2.3');
    },
  );

  it('[AK Befehl] andere Nachrichten und andere !rust-Unterbefehle bekommen keine Antwort', async () => {
    const { chat } = await setup();
    chat.status('connected');
    for (const text of [
      'hallo',
      '',
      'status',
      '!rust foo',
      '!rust help me',
      '!rust statusx',
      'bitte !rust status',
      '!ping',
    ]) {
      chat.say(text);
    }
    await sleep(50);
    expect(chat.sent).toHaveLength(0);
    // Kontrolle: danach funktioniert der Befehl noch und liefert genau eine Antwort
    chat.say('!rust status');
    await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
    await sleep(30);
    expect(chat.sent).toHaveLength(1);
  });

  it('[AK Verbindung] Status-Wechsel erscheinen als Log-Zeilen "<ISO> piscord: <status>"', async () => {
    const { chat, logs } = await setup();
    chat.status('connecting');
    chat.status('connected');
    chat.status('reconnecting');
    const lines = logs.join('\n');
    for (const s of ['connecting', 'connected', 'reconnecting']) {
      expect(lines).toMatch(new RegExp(`^${ISO} piscord: ${s}$`, 'm'));
    }
    const order = ['connecting', 'connected', 'reconnecting'].map((s) => lines.indexOf(`piscord: ${s}`));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('[AK Start/Stop] start verbindet, stop schließt die Verbindung', async () => {
    const { chat, app } = await setup();
    expect(chat.connected).toBe(1);
    await app.stop();
    expect(chat.closed).toBeGreaterThanOrEqual(1);
  });
});
