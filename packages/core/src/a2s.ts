// Steam-Server-Abfrage (A2S) für Rust: nur `A2S_RULES`, nach dem Vorbild von `tools/a2s_probe.py`.
import dgram from 'node:dgram';
import { isIPv6 } from 'node:net';

const TIMEOUT_MS = 3_000;
const SINGLE = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const SPLIT = Buffer.from([0xfe, 0xff, 0xff, 0xff]);
const CHALLENGE_CODE = 0x41;
const RULES_CODE = 0x45;

export interface A2s {
  /** `A2S_RULES` des Servers; nach 3 s ohne vollständige Antwort Fehler */
  rules(host: string, port: number): Promise<Record<string, string>>;
}

/** Liest eine nullterminierte Zeichenkette ab `start`; `end` zeigt hinter das Terminator-Byte */
function cstr(b: Buffer, start: number): { text: string; end: number } {
  const j = b.indexOf(0, start);
  if (j < 0) throw new Error('A2S: Antwort abgeschnitten');
  return { text: b.toString('utf8', start, j), end: j + 1 };
}

/** Antwort von `A2S_RULES` ohne den Header `ff ff ff ff` */
export function parseRules(d: Buffer): Record<string, string> {
  if (d[0] !== RULES_CODE || d.length < 3) throw new Error('A2S: unerwartete RULES-Antwort');
  const out: Record<string, string> = {};
  let i = 3;
  for (let n = d.readUInt16LE(1); n > 0; n--) {
    const k = cstr(d, i);
    const v = cstr(d, k.end);
    out[k.text] = v.text;
    i = v.end;
  }
  return out;
}

export class UdpA2s implements A2s {
  rules(host: string, port: number): Promise<Record<string, string>> {
    const socket = dgram.createSocket(isIPv6(host) ? 'udp6' : 'udp4');
    return new Promise((resolve, reject) => {
      let parts = new Map<number, Buffer>();
      let splitId: number | undefined;
      let onReply: (reply: Buffer) => void = () => {};
      let done = false;
      const finish = (e?: Error, value?: Record<string, string>) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        socket.close();
        if (value) resolve(value);
        else reject(e);
      };
      const timer = setTimeout(() => finish(new Error('A2S: Zeitüberschreitung')), TIMEOUT_MS);

      /** Sendet die Anfrage; `then` bekommt die vollständige (ggf. zusammengesetzte) Antwort ohne Header */
      const ask = (challenge: Buffer, then: (reply: Buffer) => void) => {
        parts = new Map();
        splitId = undefined;
        onReply = then;
        socket.send(Buffer.concat([SINGLE, Buffer.from('V'), challenge]), (e) => e && finish(e));
      };

      socket.on('error', (e) => finish(e));
      socket.on('message', (data) => {
        try {
          let packet = data;
          if (data.subarray(0, 4).equals(SPLIT)) {
            const id = data.readInt32LE(4);
            if (data.readUInt32LE(4) & 0x80000000) throw new Error('A2S: komprimiert nicht unterstützt');
            if (splitId !== undefined && id !== splitId) return;
            splitId = id;
            const total = data.readUInt8(8);
            const num = data.readUInt8(9);
            if (num >= total || parts.has(num)) return;
            parts.set(num, data.subarray(12));
            if (parts.size < total) return;
            packet = Buffer.concat(Array.from({ length: total }, (_, n) => parts.get(n) ?? Buffer.alloc(0)));
          }
          if (!packet.subarray(0, 4).equals(SINGLE)) throw new Error('A2S: unerwartetes Paket');
          onReply(packet.subarray(4));
        } catch (e) {
          finish(e as Error);
        }
      });

      const result = (reply: Buffer) => {
        try {
          finish(undefined, parseRules(reply));
        } catch (e) {
          finish(e as Error);
        }
      };
      // Verbunden nimmt der Socket nur Antworten von `host:port` an. Ohne Callback an `connect`,
      // sonst landet ein Verbindungsfehler nicht als 'error' bei `finish`, und `send` wirft unbehandelt.
      socket.once('connect', () =>
        ask(SINGLE, (reply) => {
          if (reply[0] !== CHALLENGE_CODE) return result(reply);
          ask(reply.subarray(1, 5), result);
        }),
      );
      try {
        socket.connect(port, host);
      } catch (e) {
        finish(e as Error);
      }
    });
  }
}
