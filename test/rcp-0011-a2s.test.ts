// RCP-0011-a2s: A2S-Abfrage RULES (src/a2s.ts) gegen einen lokalen UDP-Server auf 127.0.0.1, ohne Netz.
// Paketformat wie in tools/a2s_probe.py: Challenge (`A` + 4 Byte), RULES (`E` + u16 Anzahl + Schlüssel/Wert),
// Split-Pakete im Source-Format (`fe ff ff ff`, id i32, total u8, nummer u8, größe i16).
import dgram from 'node:dgram';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

interface A2sLike {
  rules(host: string, port: number): Promise<Record<string, string>>;
}

/**
 * Die Schnittstelle benennt die echte Umsetzung in `src/a2s.ts` nicht (nur `interface A2s`). Der Test nimmt die
 * Exporte des Moduls und nutzt den, der (aufgerufen oder mit `new`) ein Objekt mit `rules` liefert.
 */
async function realA2s(): Promise<A2sLike> {
  const mod = (await import('../packages/core/src/a2s.js')) as Record<string, unknown>;
  for (const value of Object.values(mod)) {
    if (value && typeof value === 'object' && typeof (value as A2sLike).rules === 'function') return value as A2sLike;
    if (typeof value !== 'function') continue;
    for (const make of [() => (value as () => unknown)(), () => new (value as new () => unknown)()]) {
      try {
        const r = make() as A2sLike | undefined;
        if (r && typeof r.rules === 'function') return r;
      } catch {
        // nächster Versuch
      }
    }
  }
  throw new Error('src/a2s.ts exportiert keine Umsetzung von A2s');
}

const HEADER = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const cstr = (s: string) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);

function rulesBody(rules: Record<string, string>): Buffer {
  const count = Buffer.alloc(2);
  count.writeUInt16LE(Object.keys(rules).length);
  return Buffer.concat([
    HEADER,
    Buffer.from('E'),
    count,
    ...Object.entries(rules).flatMap(([k, v]) => [cstr(k), cstr(v)]),
  ]);
}

function challenge(bytes: number[]): Buffer {
  return Buffer.concat([HEADER, Buffer.from('A'), Buffer.from(bytes)]);
}

/** teilt `payload` in `parts` Fragmente im Source-Format */
function split(payload: Buffer, parts: number, id = 0x1234): Buffer[] {
  const size = Math.ceil(payload.length / parts);
  const out: Buffer[] = [];
  for (let n = 0; n < parts; n++) {
    const chunk = payload.subarray(n * size, (n + 1) * size);
    const head = Buffer.alloc(12);
    Buffer.from([0xfe, 0xff, 0xff, 0xff]).copy(head, 0);
    head.writeInt32LE(id | 0, 4);
    head.writeUInt8(parts, 8);
    head.writeUInt8(n, 9);
    head.writeInt16LE(chunk.length, 10);
    out.push(Buffer.concat([head, chunk]));
  }
  return out;
}

const servers: dgram.Socket[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** UDP-Server auf 127.0.0.1; `handle` bekommt jede Anfrage und antwortet über `reply` */
async function udpServer(
  handle: (
    req: Buffer,
    reply: (...packets: Buffer[]) => void,
    n: number,
    from: { port: number; address: string },
  ) => void,
): Promise<{ port: number; requests: Buffer[] }> {
  const sock = dgram.createSocket('udp4');
  servers.push(sock);
  const requests: Buffer[] = [];
  sock.on('message', (msg, rinfo) => {
    requests.push(msg);
    handle(
      msg,
      (...packets) => {
        for (const p of packets) sock.send(p, rinfo.port, rinfo.address);
      },
      requests.length,
      rinfo,
    );
  });
  await new Promise<void>((resolve) => sock.bind(0, '127.0.0.1', resolve));
  return { port: (sock.address() as AddressInfo).port, requests };
}

const RULES = { fps: '105', fps_avg: '106', ent_cnt: '209000', 'server.hostname': 'Größe ü' };

describe('RCP-0011-a2s Parser', () => {
  it('[AK RULES-Antwort] liest eine einzelne RULES-Antwort in eine Map Schlüssel → Wert (UTF-8)', async () => {
    const srv = await udpServer((_req, reply) => reply(rulesBody(RULES)));
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).resolves.toEqual(RULES);
  });

  it('[AK RULES-Antwort] leere Regelliste ergibt eine leere Map', async () => {
    const srv = await udpServer((_req, reply) => reply(rulesBody({})));
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).resolves.toEqual({});
  });

  it('[AK Challenge] schickt A2S_RULES (`V`) mit Challenge -1, wiederholt die Anfrage mit der erhaltenen Challenge', async () => {
    const srv = await udpServer((req, reply, n) => {
      if (n === 1) reply(challenge([0x11, 0x22, 0x33, 0x44]));
      else if (req.subarray(5, 9).equals(Buffer.from([0x11, 0x22, 0x33, 0x44]))) reply(rulesBody(RULES));
    });
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).resolves.toEqual(RULES);
    expect(srv.requests).toHaveLength(2);
    expect([...srv.requests[0]!]).toEqual([0xff, 0xff, 0xff, 0xff, 0x56, 0xff, 0xff, 0xff, 0xff]);
    expect([...srv.requests[1]!]).toEqual([0xff, 0xff, 0xff, 0xff, 0x56, 0x11, 0x22, 0x33, 0x44]);
  });

  it('[AK Split-Pakete] RULES in zwei Fragmenten im Source-Format', async () => {
    const srv = await udpServer((_req, reply) => reply(...split(rulesBody(RULES), 2)));
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).resolves.toEqual(RULES);
  });

  it('[AK Split-Pakete] Fragmente in falscher Reihenfolge werden nach Nummer zusammengesetzt', async () => {
    const srv = await udpServer((_req, reply) => {
      const parts = split(rulesBody(RULES), 3);
      reply(parts[2]!, parts[0]!, parts[1]!);
    });
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).resolves.toEqual(RULES);
  });

  it('[AK Challenge + Split] Challenge zuerst, danach geteilte Antwort', async () => {
    const srv = await udpServer((_req, reply, n) => {
      if (n === 1) reply(challenge([1, 2, 3, 4]));
      else reply(...split(rulesBody(RULES), 2));
    });
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).resolves.toEqual(RULES);
    expect(srv.requests).toHaveLength(2);
  });

  it('[AK Timeout] ohne Antwort bricht rules nach etwa 3 s mit Fehler ab', async () => {
    const srv = await udpServer(() => {});
    const a2s = await realA2s();
    const start = Date.now();
    await expect(a2s.rules('127.0.0.1', srv.port)).rejects.toBeInstanceOf(Error);
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(2_800);
    expect(took).toBeLessThan(4_500);
  }, 8_000);

  it('[AK Timeout] nach der Challenge bleibt die Antwort aus: ebenfalls Fehler nach etwa 3 s', async () => {
    const srv = await udpServer((_req, reply, n) => {
      if (n === 1) reply(challenge([9, 9, 9, 9]));
    });
    const a2s = await realA2s();
    const start = Date.now();
    await expect(a2s.rules('127.0.0.1', srv.port)).rejects.toBeInstanceOf(Error);
    expect(Date.now() - start).toBeLessThan(4_500);
  }, 8_000);

  it('[AK Timeout] fehlendes Fragment eines Split-Pakets: Fehler nach etwa 3 s', async () => {
    const srv = await udpServer((_req, reply) => {
      reply(split(rulesBody(RULES), 2)[0]!);
    });
    const a2s = await realA2s();
    const start = Date.now();
    await expect(a2s.rules('127.0.0.1', srv.port)).rejects.toBeInstanceOf(Error);
    expect(Date.now() - start).toBeLessThan(4_500);
  }, 8_000);
});

/** zweiter lokaler UDP-Socket, der an den Port des Clients sendet (fremder Absender) */
async function foreignSender(): Promise<(packets: Buffer[], to: { port: number; address: string }) => void> {
  const sock = dgram.createSocket('udp4');
  servers.push(sock);
  await new Promise<void>((resolve) => sock.bind(0, '127.0.0.1', resolve));
  return (packets, to) => {
    for (const p of packets) sock.send(p, to.port, to.address);
  };
}

describe('RCP-0011-a2s Klarstellungen: Absender, Kompression, Fragmente', () => {
  it('[Klarstellung Absender] Antwort eines fremden Absenders wird ignoriert, die echte kommt an', async () => {
    const foreign = await foreignSender();
    const srv = await udpServer((_req, reply, _n, from) => {
      foreign([rulesBody({ fps: '1', ent_cnt: '1' })], from);
      setTimeout(() => reply(rulesBody(RULES)), 100);
    });
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).resolves.toEqual(RULES);
  });

  it('[Klarstellung Absender] antwortet nur der fremde Absender: Fehler (Timeout)', async () => {
    const foreign = await foreignSender();
    const srv = await udpServer((_req, _reply, _n, from) => {
      foreign([rulesBody({ fps: '1', ent_cnt: '1' })], from);
    });
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).rejects.toBeInstanceOf(Error);
  }, 8_000);

  it('[Klarstellung Kompression] Split-Antwort mit gesetztem Kompressionsbit ergibt einen Fehler', async () => {
    const srv = await udpServer((_req, reply) => reply(...split(rulesBody(RULES), 2, 0x80001234)));
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).rejects.toBeInstanceOf(Error);
  }, 8_000);

  it('[Klarstellung Fragmente] Fragmentnummer >= total wird verworfen, kein falsches Ergebnis', async () => {
    const srv = await udpServer((_req, reply) => {
      const parts = split(rulesBody(RULES), 2);
      const bad = Buffer.from(parts[1]!);
      bad.writeUInt8(2, 9); // Nummer 2 bei total 2
      reply(parts[0]!, bad);
    });
    const a2s = await realA2s();
    await expect(a2s.rules('127.0.0.1', srv.port)).rejects.toBeInstanceOf(Error);
  }, 8_000);
});
