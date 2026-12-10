// Echte Umsetzung von RustPlusRelay: WebSocket zum Facepunch-Relay, Protobuf `proto/rustplus.proto`.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';
import WebSocket from 'ws';
import { printable, RustPlusError, type RelayConnection, type RustPlusRelay } from './ports.js';

const RELAY = 'wss://companion-rust.facepunch.com/socket';
const ORIGIN = 'https://app.playrust.com';
const REQUEST_TIMEOUT_MS = 10_000;
const PING_MS = 30_000;
const PONG_MS = 10_000;

// src/rustplus/relay.ts und dist/rustplus/relay.js liegen gleich tief: ../../proto
const defaultProtoFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../proto/rustplus.proto');

interface Codec {
  AppRequest: protobuf.Type;
  AppMessage: protobuf.Type;
}

function load(file: string): Codec {
  // Facepunch sendet nicht mehr jedes proto2-`required`-Feld (z. B. AppInfo.queuedPlayers): alles optional lesen
  const root = protobuf.parse(readFileSync(file, 'utf8').replace(/\brequired\b/g, 'optional')).root;
  return { AppRequest: root.lookupType('rustplus.AppRequest'), AppMessage: root.lookupType('rustplus.AppMessage') };
}

let loaded: Codec | undefined;
const codec = (): Codec => (loaded ??= load(defaultProtoFile));

/**
 * Legt die Protobuf-Datei fest. Nur nötig, wenn der Kern gebündelt läuft und `proto/` nicht neben ihm liegt
 * (Desktop-App); vor der ersten Nutzung aufrufen. Wirft, wenn die Datei fehlt oder nicht lesbar ist.
 */
export function useProtoFile(file: string): void {
  loaded = load(file);
}

/** Kodiert einen `AppRequest` (`seq`, `playerId`, `playerToken` und die Anfrage, z. B. `{ getInfo: {} }`). */
export function encodeRequest(request: Record<string, unknown>): Uint8Array {
  const { AppRequest } = codec();
  return AppRequest.encode(AppRequest.fromObject(request)).finish();
}

/** Dekodiert einen `AppMessage` zu `{ response?, broadcast? }`; 64-Bit-Zahlen als Strings, Enums als Namen. */
export function decodeMessage(data: Uint8Array): {
  response?: Record<string, unknown>;
  broadcast?: Record<string, unknown>;
} {
  const { AppMessage } = codec();
  return AppMessage.toObject(AppMessage.decode(data), { longs: String, enums: String, defaults: false });
}

const base64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

export class FacepunchRelay implements RustPlusRelay {
  /** Parameter nur für Tests ohne Netz (lokaler Server, kurze Keepalive-Zeiten) */
  constructor(private readonly options: { baseUrl?: string; pingMs?: number; pongMs?: number } = {}) {}

  connect(
    opts: { serverId: string; token: string; playerId: string; playerToken: string },
    events: {
      status(s: 'connecting' | 'connected' | 'closed', reason?: string): void;
      broadcast(b: Record<string, unknown>): void;
    },
  ): RelayConnection {
    const url = `${this.options.baseUrl ?? RELAY}/${encodeURIComponent(opts.serverId)}?v=${Date.now()}`;
    const ws = new WebSocket(url, ['rustplus.auth.v1', base64url(opts.token)], { origin: ORIGIN });
    const pending = new Map<
      number,
      { resolve(r: Record<string, unknown>): void; reject(e: Error): void; timer: NodeJS.Timeout }
    >();
    let seq = 0;
    let closed = false;
    let lastError: string | undefined;
    let pingTimer: NodeJS.Timeout | undefined;
    let pongTimer: NodeJS.Timeout | undefined;
    const stopKeepalive = () => {
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
    };

    const rejectAll = () => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new RustPlusError('UNAVAILABLE', 'Verbindung geschlossen'));
      }
      pending.clear();
    };
    const finish = (reason: string) => {
      if (closed) return;
      closed = true;
      stopKeepalive();
      rejectAll();
      events.status('closed', printable(reason, 80));
    };

    events.status('connecting');
    ws.on('open', () => {
      // Ein stilles Ende der Verbindung (kein Pong) erkennen, sonst bliebe sie ewig „verbunden“
      pingTimer = setInterval(() => {
        ws.ping();
        clearTimeout(pongTimer);
        pongTimer = setTimeout(() => {
          lastError = 'keine Antwort';
          ws.terminate();
        }, this.options.pongMs ?? PONG_MS);
      }, this.options.pingMs ?? PING_MS);
      events.status('connected');
    });
    ws.on('pong', () => clearTimeout(pongTimer));
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      let message;
      try {
        message = decodeMessage(data as Buffer);
      } catch {
        return;
      }
      const response = message.response;
      const waiting = response && pending.get(Number(response.seq));
      if (response && waiting) {
        pending.delete(Number(response.seq));
        clearTimeout(waiting.timer);
        if (response.error) {
          waiting.reject(new RustPlusError('UNAVAILABLE', `Relay-Fehler: ${JSON.stringify(response.error)}`));
        } else waiting.resolve(response);
      } else if (message.broadcast) events.broadcast(message.broadcast);
    });
    ws.on('error', (e) => {
      lastError = e.message;
    });
    ws.on('unexpected-response', (req, res) => {
      lastError = `HTTP ${res.statusCode}`;
      req.destroy();
      finish(lastError);
    });
    ws.on('close', (code, reason) => finish(lastError ?? (`${code} ${reason.toString()}`.trim() || 'geschlossen')));

    return {
      request(body) {
        return new Promise((resolve, reject) => {
          if (closed || ws.readyState !== WebSocket.OPEN) {
            reject(new RustPlusError('UNAVAILABLE', 'nicht verbunden'));
            return;
          }
          seq += 1;
          const mySeq = seq;
          const timer = setTimeout(() => {
            pending.delete(mySeq);
            reject(new RustPlusError('UNAVAILABLE', 'keine Antwort vom Relay'));
          }, REQUEST_TIMEOUT_MS);
          pending.set(mySeq, { resolve, reject, timer });
          try {
            ws.send(
              encodeRequest({ ...body, seq: mySeq, playerId: opts.playerId, playerToken: Number(opts.playerToken) }),
              (e) => {
                if (!e) return;
                clearTimeout(timer);
                pending.delete(mySeq);
                reject(new RustPlusError('UNAVAILABLE', e.message));
              },
            );
          } catch (e) {
            clearTimeout(timer);
            pending.delete(mySeq);
            reject(new RustPlusError('UNAVAILABLE', e instanceof Error ? e.message : String(e)));
          }
        });
      },
      close() {
        // Absichtliches Schließen: keine Statusmeldung mehr
        closed = true;
        stopKeepalive();
        rejectAll();
        ws.terminate();
      },
    };
  }
}
