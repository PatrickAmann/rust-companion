import dgram from 'node:dgram';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UdpA2s } from '../packages/core/src/a2s.js';
import { openDb } from '../packages/core/src/db/index.js';
import { createInfo } from '../packages/core/src/info.js';
import type { Card } from '../packages/core/src/chat.js';

const H = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const z = (s: string) => Buffer.concat([Buffer.from(s), Buffer.from([0])]);

describe('UdpA2s', () => {
  const sockets: dgram.Socket[] = [];
  afterEach(() => sockets.splice(0).forEach((s) => s.close()));

  async function server(handler: (msg: Buffer, reply: (b: Buffer) => void) => void): Promise<number> {
    const s = dgram.createSocket('udp4');
    sockets.push(s);
    s.on('message', (msg, r) => handler(msg, (b) => s.send(b, r.port, r.address)));
    await new Promise<void>((resolve) => s.bind(0, '127.0.0.1', resolve));
    return s.address().port;
  }

  it('Challenge, danach geteilte Antwort', async () => {
    const count = Buffer.alloc(2);
    count.writeUInt16LE(2);
    const body = Buffer.concat([H, Buffer.from('E'), count, z('fps'), z('105'), z('ent_cnt'), z('209000')]);
    const split = (n: number, part: Buffer) => {
      const h = Buffer.alloc(8);
      h.writeInt32LE(7, 0);
      h.writeUInt8(2, 4);
      h.writeUInt8(n, 5);
      return Buffer.concat([Buffer.from([0xfe, 0xff, 0xff, 0xff]), h, part]);
    };
    const port = await server((msg, reply) => {
      if (msg.subarray(5).equals(H)) return reply(Buffer.concat([H, Buffer.from('A'), Buffer.from([1, 2, 3, 4])]));
      expect([...msg.subarray(5)]).toEqual([1, 2, 3, 4]);
      reply(split(1, body.subarray(20)));
      reply(split(0, body.subarray(0, 20)));
    });
    expect(await new UdpA2s().rules('127.0.0.1', port)).toEqual({ fps: '105', ent_cnt: '209000' });
  });

  it('Timeout ohne Antwort', async () => {
    const port = await server(() => {});
    await expect(new UdpA2s().rules('127.0.0.1', port)).rejects.toThrow(/Zeitüberschreitung/);
  }, 10_000);
});

describe('Info: Tag und Nacht', () => {
  async function render(time: number): Promise<string> {
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rcp11-')), 'x.sqlite'));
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
            ? { info: { name: 'S', players: 1, maxPlayers: 2, queuedPlayers: 0, wipeTime: 0, mapSize: 3000, seed: 1 } }
            : { time: { dayLengthMinutes: 60, sunrise: 7, sunset: 19, time } },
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
    return sent[0]!.fields!.find((f) => f.name === 'Im Spiel')!.value;
  }

  it('Tag: Nacht in', async () => expect(await render(12)).toBe('12:00 · Nacht in 17 min'));
  it('Nacht: Tag in, über Mitternacht', async () => expect(await render(23)).toBe('23:00 · Tag in 20 min'));
});
