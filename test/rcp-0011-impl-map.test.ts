import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../packages/core/src/db/index.js';
import { createInfo } from '../packages/core/src/info.js';
import type { Card } from '../packages/core/src/chat.js';

describe('Info: Karte ohne Tausenderpunkt', () => {
  it('Kartengröße und Seed ohne Punkt, Spieler mit Punkt', async () => {
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rcp11map-')), 'x.sqlite'));
    let sent: Card[] = [];
    const info = createInfo({
      db,
      chat: {
        capabilities: () => new Set(['cards']),
        send: async (_c: number, _t: string, extra?: { cards?: Card[] }) => {
          sent = extra?.cards ?? [];
          return 1;
        },
      } as never,
      servers: {
        active: () => ({ relayId: 'r', name: 'S' }),
        connected: () => true,
        request: async (b: Record<string, unknown>) =>
          'getInfo' in b
            ? {
                info: {
                  name: 'S',
                  players: 1234,
                  maxPlayers: 2000,
                  queuedPlayers: 0,
                  wipeTime: 0,
                  mapSize: 3750,
                  seed: 7950,
                },
              }
            : { time: { dayLengthMinutes: 60, sunrise: 7, sunset: 19, time: 12 } },
        statusLines: () => [],
      } as never,
      bm: { address: () => undefined },
      channelFor: () => 1,
      formatDuration: (ms) => `${Math.floor(ms / 60_000)} min`,
      now: () => 0,
      timeZone: 'UTC',
      log: () => {},
    });
    await info.tick();
    const f = Object.fromEntries(sent[0]!.fields!.map((x) => [x.name, x.value]));
    expect(f['Karte']).toBe('3750 · Seed 7950');
    expect(f['Spieler']).toBe('1.234/2.000 · Queue 0');
  });
});
