import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import { fitCards } from '../packages/core/src/cards.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { channelRoles } from '../packages/core/src/db/schema.js';
import { helpCards, helpText } from '../packages/core/src/help.js';

const channels = [
  { role: 'info', name: 'rust-info' },
  { role: 'alarme', name: undefined },
  { role: 'events', name: 'ev' },
  { role: 'geraete', name: undefined },
  { role: 'team', name: 'tm' },
] as const;

describe('help', () => {
  it('Kanalzeilen und Admin-Markierung', () => {
    const text = helpText({ bm: true, channels: [...channels] });
    expect(text).toContain('info: #rust-info');
    expect(text).toContain('alarme: fehlt (Kanal rust-alarme anlegen oder !rust setup alarme)');
    expect(text).toContain('`!rust alarm test` – Test-Alarm senden (Admins/Mods)');
    // RCP-0057: Einrichtung in der App, nicht mehr in Piscord
    expect(text).not.toContain('!rust server use');
    expect(text).not.toContain('!rust link');
    expect(text).not.toMatch(/`!rust status` .*Admins/);
    expect(text.match(/`!rust help`/g)).toHaveLength(1);
  });

  it('ohne BM nur der Hinweissatz; Karten bleiben in den Grenzen', () => {
    const opts = { bm: false, channels: [...channels] };
    const text = helpText(opts);
    expect(text).toContain('Battlemetrics ist nicht eingerichtet (RC_BM_TOKEN fehlt).');
    expect(text).not.toContain('!rust players');
    const cards = helpCards(opts);
    expect(cards.map((c) => c.title)).toEqual([
      'Kopplung',
      'Server',
      'Battlemetrics',
      'Geräte',
      'Alarm',
      'Einrichtung',
      'Kanäle',
    ]);
    expect(fitCards(cards)).toEqual(cards);
  });
});

describe('help in der App', () => {
  it('Kanalnamen werden neutralisiert', async () => {
    const sent: string[] = [];
    let say: (content: string) => void = () => {};
    const chat = {
      connect: async () => {},
      close: async () => {},
      send: async (_c: number, content: string) => {
        sent.push(content);
        return 1;
      },
      edit: async () => {},
      delete: async () => {},
      openDm: async () => 1,
      memberName: () => undefined,
      memberRole: () => undefined,
      channels: () => [
        { id: 1, name: 'a\nb', kind: 'text' },
        { id: 2, name: '<@x>', kind: 'text' },
      ],
      onChannels: () => {},
      onMessage: (cb: (m: ChatMessage) => void) => {
        say = (content) => cb({ channelId: 5, messageId: 1, author: 'ab:cd', content, dm: false });
      },
      onStatus: () => {},
    } as unknown as ChatPort;
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0017-')), 'rc.sqlite'));
    db.insert(channelRoles)
      .values([
        { role: 'info', channelId: 1 },
        { role: 'alarme', channelId: 2 },
      ])
      .run();
    const app = createApp({ chat, version: '1', now: Date.now, log: () => {}, db } as never);
    await app.start();
    say('!rust help');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toContain('info: #a b');
    expect(sent[0]).not.toContain('<@x>');
    expect(sent[0]).toContain('alarme: #<​@x>');
  });
});
