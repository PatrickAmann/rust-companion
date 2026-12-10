// RCP-0009: Namen im Alarm sind nicht doppelt neutralisiert (wie bei `!rust tracked`)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { Battlemetrics } from '../packages/core/src/battlemetrics/ports.js';
import { createBm } from '../packages/core/src/bm.js';
import type { ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';

it('Name und Gruppe mit <@ erscheinen im Alarm wie in !rust tracked', async () => {
  const t = Date.parse('2026-12-07T10:00:00Z');
  const bm: Battlemetrics = {
    async searchServers() {
      return [{ id: '42', name: 'Srv', players: 1, maxPlayers: 10 }];
    },
    async server() {
      return {
        server: { id: '42', name: 'Srv', players: 1, maxPlayers: 10 },
        players: [{ id: '1', name: 'A<@123>', sessionStart: t - 60_000 }],
      };
    },
    async player() {
      return { id: '9', name: 'Zed', online: false, lastSeen: null };
    },
  };
  const mod = createBm({
    db: openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rcp9-')), 'x.sqlite')),
    bm,
    chat: { send: async () => 1 } as unknown as ChatPort,
    active: () => ({ relayId: 'r', name: 'Srv' }),
    isStaff: () => true,
    channelFor: () => 5,
    formatDuration: () => '1 min',
    now: () => t,
    log: () => undefined,
  });
  await mod.poll();
  await mod.track('1 "G<@5>"');
  const tracked = mod.tracked();
  expect(tracked).toContain('A<\u200b@123>');
  const alarm = mod.alarmLines('r', t, () => '11:00').join('\n');
  expect(alarm).toContain('A<\u200b@123>');
  expect(alarm).toContain('G<\u200b@5>');
  expect(alarm).not.toContain('< @');
});
