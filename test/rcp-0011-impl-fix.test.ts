import dgram from 'node:dgram';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UdpA2s } from '../packages/core/src/a2s.js';
import { openDb } from '../packages/core/src/db/index.js';
import { createInfo } from '../packages/core/src/info.js';

const H = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const z = (s: string) => Buffer.concat([Buffer.from(s), Buffer.from([0])]);
const rules = (fps: string) => Buffer.concat([H, Buffer.from('E'), Buffer.from([1, 0]), z('fps'), z(fps)]);

describe('UdpA2s (Fix-Runde)', () => {
  const sockets: dgram.Socket[] = [];
  afterEach(() => sockets.splice(0).forEach((s) => s.close()));

  async function server(handler: (reply: (b: Buffer, from?: dgram.Socket) => void) => void): Promise<number> {
    const s = dgram.createSocket('udp4');
    sockets.push(s);
    s.on('message', (_msg, r) => handler((b, from = s) => from.send(b, r.port, r.address)));
    await new Promise<void>((resolve) => s.bind(0, '127.0.0.1', resolve));
    return s.address().port;
  }
  const frag = (id: number, total: number, num: number, part: Buffer) => {
    const h = Buffer.alloc(12);
    Buffer.from([0xfe, 0xff, 0xff, 0xff]).copy(h, 0);
    h.writeUInt32LE(id >>> 0, 4);
    h.writeUInt8(total, 8);
    h.writeUInt8(num, 9);
    return Buffer.concat([h, part]);
  };

  it('ignoriert Antworten von fremden Absendern', async () => {
    const stranger = dgram.createSocket('udp4');
    sockets.push(stranger);
    const port = await server((reply) => {
      reply(rules('1'), stranger);
      setTimeout(() => reply(rules('60')), 50);
    });
    expect(await new UdpA2s().rules('127.0.0.1', port)).toEqual({ fps: '60' });
  });

  it('doppelte und ungültige Fragmente werden verworfen', async () => {
    const full = rules('60');
    const half = Math.ceil(full.length / 2);
    const port = await server((reply) => {
      reply(frag(5, 2, 0, full.subarray(0, half)));
      reply(frag(5, 2, 0, Buffer.from('zz')));
      reply(frag(5, 2, 2, Buffer.from('xx')));
      reply(frag(5, 2, 1, full.subarray(half)));
    });
    expect(await new UdpA2s().rules('127.0.0.1', port)).toEqual({ fps: '60' });
  });

  it('komprimierte Split-Antwort: Fehler, weitere Pakete stürzen nicht ab', async () => {
    const port = await server((reply) => {
      reply(frag(0x80000005, 2, 0, Buffer.from('x')));
      reply(frag(0x80000005, 2, 1, Buffer.from('x')));
    });
    await expect(new UdpA2s().rules('127.0.0.1', port)).rejects.toThrow(/komprimiert nicht unterstützt/);
    await new Promise((r) => setTimeout(r, 100));
  });
});

describe('Info (Fix-Runde)', () => {
  function boot(opts: { cards?: () => boolean; edit?: () => Promise<void>; connected?: () => boolean }) {
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rcp11fix-')), 'x.sqlite'));
    const sent: { text: string; cards?: unknown }[] = [];
    const edits: string[] = [];
    let clock = Date.UTC(2026, 0, 1, 10, 0);
    const chat = {
      capabilities: () => new Set(opts.cards?.() === false ? [] : ['cards']),
      send: async (_c: number, text: string, extra?: { cards?: unknown }) => sent.push({ text, cards: extra?.cards }),
      edit: async (_id: number, text: string) => {
        await opts.edit?.();
        edits.push(text);
      },
    };
    const info = createInfo({
      db,
      chat: chat as never,
      servers: {
        active: () => ({ relayId: 'r', name: 'S' }),
        connected: opts.connected ?? (() => true),
        request: async (b: Record<string, unknown>) =>
          'getInfo' in b
            ? { info: { name: 'S', players: 1, maxPlayers: 2, wipeTime: 0, mapSize: 3000, seed: 1 } }
            : { time: { dayLengthMinutes: 60, sunrise: 7, sunset: 19, time: 12 } },
        statusLines: () => [],
      } as never,
      bm: { address: () => undefined },
      channelFor: () => 1,
      formatDuration: (ms) => `${Math.floor(ms / 60_000)} min`,
      now: () => clock,
      timeZone: 'UTC',
      log: () => {},
    });
    return { info, sent, edits, advance: (ms: number) => (clock += ms) };
  }

  it('anderer Fehler beim Bearbeiten: kein neues Senden, Tick wirft', async () => {
    const env = boot({
      edit: async () => {
        throw new Error('Zeitüberschreitung');
      },
    });
    await env.info.tick();
    await expect(env.info.tick()).rejects.toThrow('Zeitüberschreitung');
    expect(env.sent).toHaveLength(1);
  });

  it('NOT_FOUND und FORBIDDEN beim Bearbeiten: neue Nachricht', async () => {
    for (const code of ['NOT_FOUND', 'FORBIDDEN']) {
      const env = boot({
        edit: async () => {
          throw Object.assign(new Error(code), { code });
        },
      });
      await env.info.tick();
      await env.info.tick();
      expect(env.sent).toHaveLength(2);
    }
  });

  it('Wechsel von Karte zu Text sendet neu', async () => {
    let cards = true;
    const env = boot({ cards: () => cards });
    await env.info.tick();
    cards = false;
    await env.info.tick();
    expect(env.sent).toHaveLength(2);
    expect(env.sent[1]!.cards).toBeUndefined();
  });

  it('Fußzeile nennt die Zeit des Stands, ohne Stand "keiner"', async () => {
    let connected = true;
    const env = boot({ cards: () => false, connected: () => connected });
    await env.info.tick();
    env.advance(5 * 60_000);
    connected = false;
    await env.info.tick();
    expect(env.edits[0]).toContain('Letzter Stand 10:00');
    const none = boot({ cards: () => false, connected: () => false });
    await none.info.tick();
    expect(none.sent[0]!.text).toContain('Letzter Stand: keiner');
  });
});
