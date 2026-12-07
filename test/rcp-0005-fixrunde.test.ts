// RCP-0005 Fix-Runde 2: Lebendmarke bei Fehlstart, Wiederholung nach gescheiterter Zustellung, Erwähnungs-Injection
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { ChatPort } from '../src/chat.js';
import { openDb } from '../src/db/index.js';
import { accounts, rustState, serverPlayers, servers } from '../src/db/schema.js';
import type {
  HistoryEntry,
  PushNotification,
  RustPlusAuth,
  RustPlusPush,
  RustPlusRelay,
} from '../src/rustplus/ports.js';

const T0 = Date.parse('2026-12-07T10:00:00Z');
const MIN = 60_000;
const FP = 'aa:01';
const body = { type: 'alarm', id: 'r1', name: 'Srv' };

function setup(opts: { history?: HistoryEntry[]; aliveAt?: number; failSends?: number; failConnect?: boolean } = {}) {
  const db = openDb(':memory:');
  db.insert(accounts)
    .values({
      fingerprint: FP,
      steamId: '1',
      steamName: 'A',
      token: 'T',
      expiresAt: T0 + 100 * MIN,
      push: {},
      linkedAt: 1,
    })
    .run();
  db.insert(servers).values({ relayId: 'r1', name: 'Srv' }).run();
  db.insert(serverPlayers).values({ fingerprint: FP, relayId: 'r1', playerId: '1', playerToken: '2' }).run();
  db.insert(rustState).values({ key: 'activeServer', value: 'r1' }).run();
  if (opts.aliveAt !== undefined)
    db.insert(rustState)
      .values({ key: 'aliveAt', value: String(opts.aliveAt) })
      .run();
  const time = { t: T0 + 10 * MIN };
  const sent: { channelId: number; content: string }[] = [];
  let failSends = opts.failSends ?? 0;
  const chat: ChatPort = {
    connect: async () => {
      if (opts.failConnect) throw new Error('connect');
    },
    close: async () => {},
    send: async (channelId, content) => {
      if (failSends-- > 0) throw new Error('send');
      sent.push({ channelId, content });
      return sent.length;
    },
    edit: async () => {},
    openDm: async () => 9,
    memberName: () => 'A',
    memberRole: () => 'user',
    channels: () => [{ id: 20, name: 'rust-alarme', kind: 'text' }],
    onChannels: () => {},
    onMessage: () => {},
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
  return { app, time, sent, fire, alive };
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
