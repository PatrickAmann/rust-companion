// RCP-0003 Fix-Runde: Erneuerung der Kopplung, getInfo-Fehler, Namen aus Pushes (kompakte Fakes, echte SQLite)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError, type PushNotification } from '../packages/core/src/rustplus/ports.js';

interface Events {
  status(s: string, reason?: string): void;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.parse('2026-12-07T10:00:00Z');
const MIN = 60_000;
const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const CH = 7;
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502 };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKEN-A', [BOB]: 'TOKEN-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const SRV = { type: 'server', id: 'relay-1', name: 'Server', playerId: '111', playerToken: '-222' };

afterEach(() => vi.useRealTimers());

async function boot() {
  const sent: { channelId: number; content: string }[] = [];
  const msgCbs: ((m: ChatMessage) => void)[] = [];
  let msgId = 1;
  const chat = {
    connect: async () => {},
    close: async () => {},
    send: async (channelId: number, content: string) => void sent.push({ channelId, content }),
    openDm: async (fp: string) => DM[fp]!,
    memberName: (fp: string) => ({ [ALICE]: 'Alice', [BOB]: 'Bob' })[fp],
    memberRole: (fp: string) => (fp === ADMIN ? 'admin' : 'user'),
    channels: () => [],
    onChannels: () => {},
    onMessage: (cb: (m: ChatMessage) => void) => void msgCbs.push(cb),
    onStatus: () => {},
  } as unknown as ChatPort;
  const time = { t: T0 };
  const names = { fail: false };
  const auth = {
    loginUrl: () => 'https://example.invalid',
    exchange: async (input: string) => {
      const fp = [ALICE, BOB].find((f) => input.includes(CODE[f]!))!;
      return { steamId: STEAM[fp]!, token: TOKEN[fp]!, expiresAt: T0 + 30 * 24 * 60 * MIN };
    },
    steamName: async () => (names.fail ? null : 'Steam'),
    history: async () => [],
  };
  const listeners: { token: string; onPush: (p: PushNotification) => void }[] = [];
  const push = {
    register: async (token: string) => ({ token }),
    unregister: async () => {},
    listen: async (creds: { token: string }, _o: unknown, onPush: (p: PushNotification) => void) => {
      listeners.push({ token: creds.token, onPush });
      return { stop: async () => {} };
    },
  };
  const conns: { opts: { token: string; playerToken: string }; events: Events; closed: number }[] = [];
  const relayState = { failInfo: false, hangInfo: false, rejectHanging: () => {} };
  const relay = {
    connect: (opts: { token: string; playerToken: string }, events: Events) => {
      const c = { opts, events, closed: 0 };
      conns.push(c);
      return {
        request: async () => {
          if (relayState.hangInfo) {
            return new Promise<never>((_, reject) => {
              relayState.rejectHanging = () => reject(new RustPlusError('UNAVAILABLE', 'closed'));
            });
          }
          if (relayState.failInfo) throw new RustPlusError('UNAVAILABLE', 'timeout');
          return { seq: 1, info: { name: 'S', players: 5, maxPlayers: 10 } };
        },
        close: () => void c.closed++,
      };
    },
  };
  const app = createApp({
    chat,
    db: openDb(':memory:'),
    auth,
    push,
    relay,
    version: '1',
    now: () => time.t,
    log: () => {},
  } as never);
  await app.start();
  const env = {
    sent,
    time,
    conns,
    relayState,
    names,
    say(content: string, author: string, dm = false) {
      for (const cb of msgCbs)
        cb({ channelId: dm ? DM[author]! : CH, messageId: msgId++, author, content, dm } as ChatMessage);
    },
    // RCP-0057: Kopplung über die Einrichtung des Kerns (`owner` wie früher `!rust link` des Mitglieds)
    async link(fp: string) {
      expect((await app.setup.link(CODE[fp]!, { owner: fp })).code).toBe('linked');
      await sleep(30);
    },
    async pair(fp: string, body: Record<string, unknown> = SRV) {
      [...listeners]
        .reverse()
        .find((l) => l.token === TOKEN[fp])!
        .onPush({
          id: `p-${Math.random()}`,
          channel: 'pairing',
          title: '',
          message: '',
          body,
        });
      await sleep(30);
    },
    async ask(text: string) {
      const before = sent.filter((s) => s.channelId === CH).length;
      env.say(text, ADMIN);
      await vi.waitFor(() => expect(sent.filter((s) => s.channelId === CH).length).toBeGreaterThan(before));
      return sent.filter((s) => s.channelId === CH).at(-1)!.content;
    },
    open: () => conns.filter((c) => c.closed === 0),
  };
  return env;
}

describe('RCP-0003 Fix-Runde Erneuerung', () => {
  it('Erneuerung bei leerem Verlauf behält den Spieler-Token, das Relay verbindet weiter', async () => {
    const env = await boot();
    await env.link(ALICE);
    await env.pair(ALICE);
    await vi.waitFor(() => expect(env.open()).toHaveLength(1));
    await env.link(ALICE);
    await vi.waitFor(() => expect(env.open()).toHaveLength(1));
    expect(env.open()[0]!.opts).toMatchObject({ token: TOKEN[ALICE], playerToken: '-222' });
    expect(await env.ask('!rust status')).not.toContain('keine gültige Kopplung');
  });

  it('Erneuerung bei gescheiterter Namensabfrage behält den bekannten Steam-Namen', async () => {
    const env = await boot();
    await env.link(ALICE);
    env.names.fail = true;
    await env.link(ALICE);
    const list = await env.ask('!rust accounts');
    expect(list).toContain('Steam');
    expect(list).not.toContain(STEAM[ALICE]);
  });

  it('Erneuerung behält den Kopplungszeitpunkt: der Haupt-Account wechselt nicht still', async () => {
    const env = await boot();
    await env.link(ALICE);
    env.time.t += MIN;
    await env.link(BOB);
    await env.pair(BOB);
    await env.pair(ALICE);
    await vi.waitFor(() => expect(env.open()[0]?.opts.token).toBe(TOKEN[ALICE]));
    env.time.t += 5 * MIN;
    await env.link(ALICE);
    await sleep(30);
    expect(env.open()).toHaveLength(1);
    expect(env.open()[0]!.opts.token).toBe(TOKEN[ALICE]);
  });
});

describe('RCP-0003 Fix-Runde getInfo', () => {
  it('scheitert getInfo: Verbindung zu, Grund im Status, Wiederverbinden mit Backoff', async () => {
    const env = await boot();
    env.relayState.failInfo = true;
    await env.link(ALICE);
    await env.pair(ALICE);
    await vi.waitFor(() => expect(env.open()).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    env.conns[0]!.events.status('connected');
    await vi.advanceTimersByTimeAsync(10);
    expect(env.conns[0]!.closed).toBeGreaterThan(0);
    expect(await env.ask('!rust status')).toContain('nicht verbunden: Server antwortet nicht');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(env.conns).toHaveLength(2);
    env.conns[1]!.events.status('connected');
    await vi.advanceTimersByTimeAsync(10);
    // zweiter Fehlschlag: ohne Zurücksetzen folgt die Pause von 15 s
    await vi.advanceTimersByTimeAsync(14_000);
    expect(env.conns).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(env.conns).toHaveLength(3);
  });
});

describe('RCP-0003 Fix-Runde closed während getInfo', () => {
  it('der Grund von closed bleibt, ein Wiederverbinden nach 5 s, nicht mehrere', async () => {
    const env = await boot();
    env.relayState.hangInfo = true;
    await env.link(ALICE);
    await env.pair(ALICE);
    await vi.waitFor(() => expect(env.open()).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    env.conns[0]!.events.status('connected');
    await vi.advanceTimersByTimeAsync(10);
    env.conns[0]!.events.status('closed', 'Relay weg');
    env.relayState.rejectHanging();
    await vi.advanceTimersByTimeAsync(10);
    expect(await env.ask('!rust status')).toContain('nicht verbunden: Relay weg');
    await vi.advanceTimersByTimeAsync(4_900);
    expect(env.conns).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(env.conns).toHaveLength(2);
    env.relayState.hangInfo = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(env.conns).toHaveLength(2);
  });

  it('lehnt das Relay den Aufbau ab (HTTP 403): Hinweis auf die Kopplung, ab der dritten Ablehnung nur alle 15 min', async () => {
    const env = await boot();
    await env.link(ALICE);
    await env.pair(ALICE);
    await vi.waitFor(() => expect(env.open()).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    env.conns[0]!.events.status('closed', 'HTTP 403');
    await vi.advanceTimersByTimeAsync(10);
    expect(await env.ask('!rust status')).toContain(
      'nicht verbunden: von Facepunch abgelehnt (HTTP 403), Kopplung erneuern',
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(env.conns).toHaveLength(2);
    env.conns[1]!.events.status('closed', 'HTTP 403');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(env.conns).toHaveLength(3);
    env.conns[2]!.events.status('closed', 'HTTP 403');
    await vi.advanceTimersByTimeAsync(14 * MIN);
    expect(env.conns).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(env.conns).toHaveLength(4);
    // ein anderer Grund zählt nicht als Ablehnung: wieder der gewöhnliche Takt
    env.conns[3]!.events.status('closed', 'Relay weg');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(env.conns).toHaveLength(5);
  });
});

describe('RCP-0003 Fix-Runde Namen', () => {
  it('Servername aus dem Push: eine Zeile, höchstens 100 Zeichen', async () => {
    const env = await boot();
    await env.link(ALICE);
    await env.pair(ALICE, { ...SRV, name: `Zeile1\nZeile2 ${'x'.repeat(200)}` });
    const list = await env.ask('!rust server');
    expect(list.split('\n')).toHaveLength(1);
    expect(list.length).toBeLessThan(130);
  });
});
