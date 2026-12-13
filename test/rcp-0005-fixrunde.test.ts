// RCP-0005 Fix-Runde 2: Lebendmarke bei Fehlstart, Wiederholung nach gescheiterter Zustellung, Erwähnungs-Injection
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts, rustState, serverPlayers, servers } from '../packages/core/src/db/schema.js';
import type {
  HistoryEntry,
  PushNotification,
  RustPlusAuth,
  RustPlusPush,
  RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';

const T0 = Date.parse('2026-12-07T10:00:00Z');
const MIN = 60_000;
const FP = 'aa:01';
const body = { type: 'alarm', id: 'r1', name: 'Srv' };

function setup(
  opts: {
    history?: HistoryEntry[];
    aliveAt?: number;
    failSends?: number;
    failConnect?: boolean;
    serverName?: string;
    slowFail?: boolean;
  } = {},
) {
  const db = openDb(':memory:');
  db.insert(accounts)
    .values({
      fingerprint: FP,
      steamId: '1',
      steamName: 'A',
      token: 'T',
      // RCP-0057: weit vor dem Ablauf (die Erinnerung ginge sonst als DM hinaus; früher scheiterte sie still)
      expiresAt: T0 + 30 * 24 * 60 * MIN,
      push: {},
      linkedAt: 1,
    })
    .run();
  db.insert(servers)
    .values({ relayId: 'r1', name: opts.serverName ?? 'Srv' })
    .run();
  db.insert(serverPlayers).values({ fingerprint: FP, relayId: 'r1', playerId: '1', playerToken: '2' }).run();
  db.insert(rustState).values({ key: 'activeServer', value: 'r1' }).run();
  if (opts.aliveAt !== undefined)
    db.insert(rustState)
      .values({ key: 'aliveAt', value: String(opts.aliveAt) })
      .run();
  const time = { t: T0 + 10 * MIN };
  const sent: { channelId: number; content: string }[] = [];
  let failSends = opts.failSends ?? 0;
  let sendCalls = 0;
  let releaseFirst: () => void = () => {};
  const firstGate = new Promise<void>((r) => (releaseFirst = r));
  let onMessage: (m: ChatMessage) => void = () => {};
  const chat: ChatPort = {
    connect: async () => {
      if (opts.failConnect) throw new Error('connect');
    },
    close: async () => {},
    send: async (channelId, content) => {
      if (opts.slowFail && sendCalls++ === 0) {
        await firstGate;
        throw new Error('send');
      }
      if (failSends-- > 0) throw new Error('send');
      sent.push({ channelId, content });
      return sent.length;
    },
    upload: async () => 'upload',
    edit: async () => {},
    delete: async () => {},
    openDm: async () => 9,
    memberName: () => 'A',
    memberRole: () => 'admin',
    channels: () => [{ id: 20, name: 'rust-alarme', kind: 'text' }],
    onChannels: () => {},
    onMessage: (cb) => {
      onMessage = cb;
    },
    onStatus: () => {},
  };
  let onPush: (p: PushNotification) => void = () => {};
  const relay: RustPlusRelay = {
    connect: (_o, events) => {
      queueMicrotask(() => events.status('connected'));
      return {
        request: async (b) =>
          'getTeamInfo' in b ? { teamInfo: { members: [{ steamId: '1', name: 'A', isOnline: true }] } } : { info: {} },
        close() {},
      };
    },
  };
  const push = {
    listen: async (_c: unknown, _o: unknown, cb: (p: PushNotification) => void) => {
      onPush = cb;
      return { stop: async () => {} };
    },
  } as unknown as RustPlusPush;
  const auth = { history: async () => opts.history ?? [] } as unknown as RustPlusAuth;
  const app = createApp({ chat, db, auth, push, relay, version: '1', now: () => time.t, log: () => {} });
  const fire = (id: string, message: string) => onPush({ id, channel: 'alarm', title: 'Alarm', message, body });
  const alive = () => db.select().from(rustState).where(eq(rustState.key, 'aliveAt')).get()?.value;
  const say = (content: string) => onMessage({ channelId: 5, messageId: 1, author: FP, content, dm: false });
  return { app, time, sent, fire, alive, say, releaseFirst: () => releaseFirst(), sendCalls: () => sendCalls };
}

describe('RCP-0005 Fix-Runde 2', () => {
  it('Fehlstart (connect scheitert) und stop() lassen die Lebendmarke unverändert', async () => {
    const env = setup({ aliveAt: T0, failConnect: true });
    await expect(env.app.start()).rejects.toThrow('connect');
    await env.app.stop();
    expect(env.alive()).toBe(String(T0));
  });

  it('scheitert die erste Zustellung, gibt die nächste Auslösung nach > 10 s eine neue Nachricht mit Erwähnung', async () => {
    const env = setup({ failSends: 1 });
    await env.app.start();
    env.fire('p1', 'Angriff');
    await new Promise((r) => setTimeout(r, 50));
    expect(env.sent).toHaveLength(0);
    env.time.t += 20_000;
    env.fire('p2', 'Angriff');
    await vi.waitFor(() => expect(env.sent).toHaveLength(1));
    expect(env.sent[0]!.content).toContain(`<@${FP}>`);
    await env.app.stop();
  });

  it('Servername mit Erwähnung bleibt beim Test-Alarm ohne Erwähnung', async () => {
    const env = setup({ serverName: 'Srv <@evil:99>' });
    await env.app.start();
    env.say('!rust alarm test');
    await vi.waitFor(() => expect(env.sent.length).toBeGreaterThan(0));
    expect(env.sent[0]!.content).toContain('TEST');
    expect(env.sent[0]!.content).not.toContain('<@evil:99>');
    await env.app.stop();
  });

  it('Auslösung während der gescheiterten ersten Zustellung wird neu zugestellt', async () => {
    const env = setup({ slowFail: true });
    await env.app.start();
    env.fire('p1', 'Angriff');
    await vi.waitFor(() => expect(env.sendCalls()).toBe(1));
    env.time.t += 20_000;
    env.fire('p2', 'Angriff');
    env.releaseFirst();
    await vi.waitFor(() => expect(env.sent).toHaveLength(1));
    expect(env.sent[0]!.content).toContain(`<@${FP}>`);
    await env.app.stop();
  });

  it('Erwähnungen in Alarmtext (live und verpasst) sind neutralisiert', async () => {
    const evil = 'Hallo <@evil:99> ihr';
    const env = setup({
      aliveAt: T0,
      history: [{ id: 'h', at: T0 + 5 * MIN, title: 'Alarm', message: evil, body }],
    });
    await env.app.start();
    await vi.waitFor(() => expect(env.sent).toHaveLength(1));
    env.time.t += 5 * MIN;
    env.fire('p1', evil);
    await vi.waitFor(() => expect(env.sent).toHaveLength(2));
    for (const m of env.sent) {
      expect(m.content).not.toContain('<@evil:99>');
      expect(m.content).toContain('evil:99');
    }
    expect(env.sent[1]!.content).toContain(`<@${FP}>`);
    await env.app.stop();
  });
});
